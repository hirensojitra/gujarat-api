/* resolvers/user.resolvers.js ------------------------------------------- */
const bcrypt = require("bcrypt");
const pool = require("../../database");
const {
  signSessionToken,
  verifySessionToken,
  tokenFromRequest,
  clearSessionCookie,
  lifetimeOf,
  authTimeOf,
} = require("../controllers/session-token");
const limiter = require("../controllers/attempt-limiter");
const store = require("../controllers/security-store");
const { sendSecurityAlert } = require("../controllers/mailer");
const twoStep = require("../controllers/two-step");


/* ───────────────────────── helpers ────────────────────────────────────── */
// pull in birthday, gender, marital_status, plus look up language
const LOGIN_SQL = `
SELECT
  ui.id              AS user_id,
  ui.pass_key,
  ui.firstname, ui.middlename, ui.lastname,
  ui.number, ui.number_verified,
  ui.role_id,
  ui.token_version,
  ue.email, ue.is_verified    AS email_verified,
  uu.username,
  ui.birthday,
  ui.gender,
  ui.marital_status,
  lang.id            AS language_id,
  lang.name          AS language_name
FROM    users_info      ui
JOIN    user_emails     ue   ON ue.user_id = ui.id AND ue.is_primary = TRUE
LEFT JOIN user_usernames uu  ON uu.user_id = ui.id AND uu.status = 'active'
LEFT JOIN languages      lang ON ui.language_id = lang.id
WHERE   LOWER(ue.email) = LOWER($1)
   OR   ui.id = (SELECT user_id FROM user_usernames
                  WHERE LOWER(username) = LOWER($1) AND status = 'active' LIMIT 1)
ORDER BY (LOWER(ue.email) = LOWER($1)) DESC
LIMIT 1;
`;

/** Same SELECT but lookup by user_id instead of email */
const GET_USER_BY_ID_SQL = `
SELECT
  ui.id              AS user_id,
  ui.pass_key,
  ui.firstname, ui.middlename, ui.lastname,
  ui.number, ui.number_verified,
  ui.role_id,
  ui.token_version,
  ue.email, ue.is_verified    AS email_verified,
  uu.username,
  ui.birthday,
  ui.gender,
  ui.marital_status,
  lang.id            AS language_id,
  lang.name          AS language_name
FROM    users_info      ui
JOIN    user_emails     ue   ON ue.user_id = ui.id AND ue.is_primary = TRUE
LEFT JOIN user_usernames uu  ON uu.user_id = ui.id AND uu.status = 'active'
LEFT JOIN languages      lang ON ui.language_id = lang.id
WHERE   ui.id = $1
LIMIT 1;
`;
const formatLocalDate = (date) => {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
};
function normaliseUser(r) {
  const unk = (v) => !v || v.toLowerCase() === "unknown";
  return {
    id: r.user_id,
    firstname: !unk(r.firstname) ? r.firstname : null,
    middlename: !unk(r.middlename) ? r.middlename : null,
    lastname: !unk(r.lastname) ? r.lastname : null,
    number: r.number && !r.number.startsWith("unknown-") ? r.number : null,
    number_verified: r.number_verified,
    role_id: r.role_id,
    email: r.email,
    email_verified: r.email_verified,
    username: r.username || null,
    birthday: r.birthday ? formatLocalDate(r.birthday) : null,
    gender: r.gender ? r.gender.toUpperCase() : null,
    marital_status: r.marital_status ? r.marital_status.toUpperCase() : null,
    language: {
      id: r.language_id || null,
      name: r.language_name || null,
    },
  };
}

function signToken(u, rememberMe = false, authTime) {
  return signSessionToken(u, rememberMe ? "7d" : "1d", u.token_version, authTime);
}

/* ───────────────────────── resolvers ──────────────────────────────────── */
const resolvers = {
  Mutation: {
    // Sign in with an email address or an active username.
    async login(_, { input: { login_id, pass_key, rememberMe } }, { req } = {}) {
      const loginId = String(login_id || "").trim();
      if (!loginId || typeof pass_key !== "string" || !pass_key) {
        throw new Error("Invalid email or password.");
      }
      limiter.loginFromIp(req);
      try {
        limiter.loginAttempt(loginId);
      } catch (err) {
        // Locked: tell the account's owner once per lock.
        const { rows: locked } = await pool.query(LOGIN_SQL, [loginId]);
        if (locked[0] && limiter.onceIn("lock-alert", locked[0].user_id)) {
          store.logSignIn({ userId: locked[0].user_id, loginId, method: "password", outcome: "locked", req });
          sendSecurityAlert(locked[0].user_id, "sign-in paused after wrong passwords", [
            "Someone entered the wrong password for your PostNew account 10 times, so signing in with a password is paused for 15 minutes.",
            "If it was you, wait and try again, or reset your password.",
          ], { device: store.describeDevice(req) });
        }
        throw err;
      }
      const { rows, rowCount } = await pool.query(LOGIN_SQL, [loginId]);
      if (!rowCount) {
        store.logSignIn({ loginId, method: "password", outcome: "wrong-password", req });
        throw new Error("Invalid email or password.");
      }
      const u = rows[0];
      // Accounts made with Google have no password until the user sets one.
      const match = !!u.pass_key && (await bcrypt.compare(pass_key, u.pass_key));
      if (!match) {
        store.logSignIn({ userId: u.user_id, loginId, method: "password", outcome: "wrong-password", req });
        throw new Error("Invalid email or password.");
      }
      limiter.loginSucceeded(loginId);
      // A session, or (two-step sign-in on) a challenge for the code.
      const result = await twoStep.sessionOrChallenge({ user: u, rememberMe, method: "password", req });
      return { ...result, user: normaliseUser(u) };
    },

    async signOut(_, __, { req, res } = {}) {
      clearSessionCookie(res, req);
      return true;
    },
  },

  Query: {
    // Checks the current session and renews it (same "Remember me", but never
    // past 30 days from sign-in). null means signed out.
    async validateToken(_, { token }, { req, res } = {}) {
      const jwtToken = token || tokenFromRequest(req);
      if (!jwtToken) return null;

      let decoded;
      try {
        decoded = await verifySessionToken(jwtToken);
      } catch (err) {
        if (err.name !== "SessionError") throw err;
        clearSessionCookie(res, req);
        return null;
      }

      const { rows, rowCount } = await pool.query(GET_USER_BY_ID_SQL, [decoded.user_id]);
      if (!rowCount) return null;
      const u = rows[0];

      let renewed;
      try {
        renewed = await signToken(u, lifetimeOf(decoded) === "7d", authTimeOf(decoded));
      } catch (err) {
        if (err.name !== "SessionError") throw err;
        // Less than a minute left of the 30 days.
        clearSessionCookie(res, req);
        return null;
      }
      return { token: renewed, user: normaliseUser(u) };
    },
    async hasRole(_, { user_id, role_code }) {
      const query = `SELECT 1 FROM users_info u JOIN roles r ON u.role_id = r.id WHERE u.id = $1 AND r.code = $2 LIMIT 1`;
      const { rowCount } = await pool.query(query, [user_id, role_code]);
      return rowCount > 0;
    },
  },
};

module.exports = { resolvers, GET_USER_BY_ID_SQL, normaliseUser };
