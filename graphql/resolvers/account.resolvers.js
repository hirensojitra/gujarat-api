// account.resolvers.js: the signed-in user's own account (My Account screens)
const bcrypt = require("bcrypt");
const pool = require("../../database");
const { GET_USER_BY_ID_SQL, normaliseUser } = require("./login.resolvers");
const {
  verifyRequest,
  verifyRequestVerified,
  signSessionToken,
  lifetimeOf,
  authTimeOf,
} = require("../controllers/session-token");

// Same rule as the database check on user_usernames.username
const { sendSecurityAlert } = require("../controllers/mailer");
const { describeDevice } = require("../controllers/security-store");

const USERNAME_RE = /^[a-zA-Z][a-zA-Z0-9_]{2,29}$/;
const RESERVED = new Set([
  "admin", "administrator", "owner", "root", "support", "help", "postnew",
  "settings", "account", "profile", "login", "logout", "system", "moderator",
]);

// Same rule as the sign-up form: 8+ characters with upper, lower, digit, symbol
function passwordProblem(pw) {
  if (typeof pw !== "string" || pw.length < 8) return "Use at least 8 characters.";
  if (pw.length > 128) return "Use at most 128 characters.";
  if (!/[A-Z]/.test(pw) || !/[a-z]/.test(pw) || !/[0-9]/.test(pw) || !/[^A-Za-z0-9]/.test(pw)) {
    return "Use upper and lower case letters, a number and a symbol.";
  }
  return null;
}

async function loadUser(userId) {
  const { rows } = await pool.query(GET_USER_BY_ID_SQL, [userId]);
  if (!rows.length) throw new Error("Account not found.");
  return rows[0];
}

function usernameProblem(name) {
  if (!USERNAME_RE.test(name)) {
    return "Use 3 to 30 letters, numbers or _, starting with a letter.";
  }
  if (RESERVED.has(name.toLowerCase())) return "That username is reserved.";
  return null;
}

/** Who else holds this username (any case), active or kept from before. */
async function usernameOwner(name) {
  const { rows } = await pool.query(
    "SELECT user_id, username FROM user_usernames WHERE LOWER(username) = LOWER($1) LIMIT 1",
    [name]
  );
  return rows[0] || null;
}

/** Raise token_version (ends every session), return a new token for this device. */
async function restartSessions(client, payload) {
  const { rows } = await client.query(
    "UPDATE users_info SET token_version = token_version + 1 WHERE id = $1 RETURNING token_version, role_id",
    [payload.user_id]
  );
  return signSessionToken(
    { user_id: payload.user_id, role_id: rows[0].role_id },
    lifetimeOf(payload),
    rows[0].token_version,
    // Keeps the session's 30-day limit: this is not a new sign-in.
    authTimeOf(payload)
  );
}

const resolvers = {
  Query: {
    async myAccount(_, __, { req }) {
      const { user_id } = await verifyRequest(req);
      const row = await loadUser(user_id);
      const { rows } = await pool.query(
        `SELECT r.name AS role_name, ui.image IS NOT NULL AND ui.image <> '' AS has_photo
           FROM users_info ui LEFT JOIN roles r ON r.id = ui.role_id
          WHERE ui.id = $1`,
        [user_id]
      );
      return {
        user: normaliseUser(row),
        role_name: rows[0]?.role_name || null,
        has_password: !!row.pass_key,
        has_photo: !!rows[0]?.has_photo,
      };
    },

    async usernameAvailable(_, { username }, { req }) {
      const { user_id } = await verifyRequest(req);
      const name = String(username || "").trim();
      const problem = usernameProblem(name);
      if (problem) return { available: false, reason: problem };
      const owner = await usernameOwner(name);
      if (owner && owner.user_id !== user_id) {
        return { available: false, reason: "That username is already taken." };
      }
      return { available: true, reason: null };
    },
  },

  Mutation: {
    async changePassword(_, { currentPassword, newPassword }, { req }) {
      const payload = await verifyRequestVerified(req);
      const row = await loadUser(payload.user_id);

      if (row.pass_key) {
        if (!currentPassword) throw new Error("Enter your current password.");
        const ok = await bcrypt.compare(currentPassword, row.pass_key);
        if (!ok) throw new Error("Your current password is incorrect.");
        if (await bcrypt.compare(newPassword, row.pass_key)) {
          throw new Error("Your new password must be different from the current one.");
        }
      }
      const problem = passwordProblem(newPassword);
      if (problem) throw new Error(problem);

      const hash = await bcrypt.hash(newPassword, 10);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("UPDATE users_info SET pass_key = $1 WHERE id = $2", [hash, payload.user_id]);
        // A new password signs out every other device.
        const token = await restartSessions(client, payload);
        await client.query("COMMIT");
        sendSecurityAlert(payload.user_id, row.pass_key ? "your password was changed" : "a password was added", [
          row.pass_key
            ? "The password for your PostNew account was changed. Other devices were signed out."
            : "A password was added to your PostNew account, so it can now also sign in with email and password.",
        ], { device: describeDevice(req) });
        return { token, user: normaliseUser(await loadUser(payload.user_id)) };
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    },

    async setUsername(_, { username }, { req }) {
      const { user_id } = await verifyRequestVerified(req);
      const name = String(username || "").trim();
      const problem = usernameProblem(name);
      if (problem) throw new Error(problem);

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const { rows } = await client.query(
          "SELECT user_id, username FROM user_usernames WHERE LOWER(username) = LOWER($1) FOR UPDATE",
          [name]
        );
        if (rows.length && rows[0].user_id !== user_id) {
          throw new Error("That username is already taken.");
        }
        await client.query(
          "UPDATE user_usernames SET status = 'inactive' WHERE user_id = $1 AND status = 'active'",
          [user_id]
        );
        if (rows.length) {
          // One of this user's own earlier usernames: use it again (new spelling allowed).
          await client.query(
            "UPDATE user_usernames SET username = $1, status = 'active' WHERE username = $2",
            [name, rows[0].username]
          );
        } else {
          await client.query(
            "INSERT INTO user_usernames (username, user_id, status) VALUES ($1, $2, 'active')",
            [name, user_id]
          );
        }
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        if (err.code === "23505") throw new Error("That username is already taken.");
        throw err;
      } finally {
        client.release();
      }
      return normaliseUser(await loadUser(user_id));
    },

    async signOutOtherDevices(_, __, { req }) {
      const payload = await verifyRequest(req);
      const token = await restartSessions(pool, payload);
      return { token, user: normaliseUser(await loadUser(payload.user_id)) };
    },
  },
};

module.exports = { resolvers, passwordProblem };
