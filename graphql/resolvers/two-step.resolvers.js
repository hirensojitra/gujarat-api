// two-step.resolvers.js: turning two-step sign-in on and off, the second
// sign-in step, and the sign-in log.
const QRCode = require("qrcode");
const pool = require("../../database");
const totp = require("../controllers/totp");
const store = require("../controllers/security-store");
const twoStep = require("../controllers/two-step");
const { sendSecurityAlert, primaryEmail } = require("../controllers/mailer");
const {
  verifyRequestVerified,
  signSessionToken,
  lifetimeOf,
  authTimeOf,
} = require("../controllers/session-token");
const { GET_USER_BY_ID_SQL, normaliseUser } = require("./login.resolvers");

async function roleCode(userId) {
  const { rows } = await pool.query(
    `SELECT r.code FROM users_info ui JOIN roles r ON r.id = ui.role_id WHERE ui.id = $1`,
    [userId]
  );
  return rows[0]?.code || null;
}

async function requireTables() {
  if (!(await store.ensureTables())) {
    throw new Error("Two-step sign-in isn't available yet. Please try again later.");
  }
}

/** Ends every other session (they must sign in again, with the code) and keeps this one. */
async function restartSessions(payload) {
  const { rows } = await pool.query(
    "UPDATE users_info SET token_version = token_version + 1 WHERE id = $1 RETURNING token_version, role_id",
    [payload.user_id]
  );
  await signSessionToken(
    { user_id: payload.user_id, role_id: rows[0].role_id },
    lifetimeOf(payload),
    rows[0].token_version,
    authTimeOf(payload)
  );
}

async function freshRecoveryCodes(userId) {
  const codes = totp.newRecoveryCodes();
  await pool.query(`UPDATE user_two_factor SET recovery_hashes = $2 WHERE user_id = $1`, [
    userId,
    codes.map(totp.hashRecovery),
  ]);
  return codes;
}

const resolvers = {
  Query: {
    async twoStepStatus(_, __, { req }) {
      const { user_id } = await verifyRequestVerified(req);
      const available = await store.ensureTables();
      const row = available ? await store.getTwoFactor(user_id) : null;
      const code = await roleCode(user_id);
      return {
        available,
        enabled: !!row?.enabled,
        recoveryCodesLeft: row?.enabled ? (row.recovery_hashes || []).length : 0,
        requiredForYou: twoStep.adminTwoStepRequired() && (code === "OWNER" || code === "ADMINISTRATOR"),
      };
    },

    async mySignIns(_, { limit }, { req }) {
      const { user_id } = await verifyRequestVerified(req);
      return store.listSignIns({ userId: user_id, limit: limit || 20 });
    },

    async allSignIns(_, { limit, userId }, { req }) {
      const { user_id } = await verifyRequestVerified(req);
      if ((await roleCode(user_id)) !== "OWNER") throw new Error("Only an Owner can see every sign-in.");
      await twoStep.assertAdminTwoStep(user_id);
      return store.listSignIns({ userId: userId || null, limit: limit || 100 });
    },
  },

  Mutation: {
    async completeTwoStepSignIn(_, { challenge, code }, { req }) {
      const done = await twoStep.completeChallenge({ challenge, code, req });
      const { rows } = await pool.query(GET_USER_BY_ID_SQL, [done.userId]);
      return { ...done, user: normaliseUser(rows[0]) };
    },

    async startTwoStepSetup(_, __, { req }) {
      const { user_id } = await verifyRequestVerified(req);
      await requireTables();
      const row = await store.getTwoFactor(user_id);
      if (row?.enabled) throw new Error("Two-step sign-in is already on.");
      const secret = totp.newSecret();
      await pool.query(
        `INSERT INTO user_two_factor (user_id, secret_enc, enabled)
         VALUES ($1, $2, FALSE)
         ON CONFLICT (user_id) DO UPDATE SET secret_enc = EXCLUDED.secret_enc, enabled = FALSE, last_step = 0`,
        [user_id, totp.encrypt(secret)]
      );
      const otpauthUrl = totp.otpauthUrl(secret, (await primaryEmail(user_id)) || "account");
      const qrDataUrl = await QRCode.toDataURL(otpauthUrl, { margin: 1, width: 220 });
      return { secret: secret.replace(/(.{4})/g, "$1 ").trim(), otpauthUrl, qrDataUrl };
    },

    async confirmTwoStepSetup(_, { code }, { req }) {
      const payload = await verifyRequestVerified(req);
      await requireTables();
      const row = await store.getTwoFactor(payload.user_id);
      if (!row) throw new Error("Start setting up two-step sign-in first.");
      if (row.enabled) throw new Error("Two-step sign-in is already on.");
      const s = totp.decrypt(row.secret_enc);
      const step = s ? totp.matchStep(s, code) : null;
      if (step === null) throw new Error("That code didn't work. Check the time on your phone and try the newest code.");
      await pool.query(
        `UPDATE user_two_factor SET enabled = TRUE, enabled_at = NOW(), last_step = $2 WHERE user_id = $1`,
        [payload.user_id, step]
      );
      const recoveryCodes = await freshRecoveryCodes(payload.user_id);
      await restartSessions(payload);
      sendSecurityAlert(payload.user_id, "two-step sign-in is on", [
        "Two-step sign-in was turned on for your PostNew account.",
        "From now on you'll enter a code from your authenticator app after your password. Other devices were signed out.",
      ], { device: store.describeDevice(req) });
      return { recoveryCodes };
    },

    async newRecoveryCodes(_, { code }, { req }) {
      const { user_id } = await verifyRequestVerified(req);
      const row = await store.getTwoFactor(user_id);
      if (!row?.enabled) throw new Error("Two-step sign-in is off.");
      if ((await twoStep.checkSecondStep(user_id, code)) !== "app") {
        throw new Error("Enter the current code from your authenticator app.");
      }
      const recoveryCodes = await freshRecoveryCodes(user_id);
      sendSecurityAlert(user_id, "new recovery codes", [
        "New recovery codes were made for your PostNew account. The old ones no longer work.",
      ], { device: store.describeDevice(req) });
      return { recoveryCodes };
    },

    async disableTwoStep(_, { code }, { req }) {
      const { user_id } = await verifyRequestVerified(req);
      const row = await store.getTwoFactor(user_id);
      if (!row?.enabled) return true;
      const c = await roleCode(user_id);
      if (twoStep.adminTwoStepRequired() && (c === "OWNER" || c === "ADMINISTRATOR")) {
        throw new Error("Owners and Administrators must keep two-step sign-in on.");
      }
      if (!(await twoStep.checkSecondStep(user_id, code))) {
        throw new Error("That code didn't work. Use a code from your app or a recovery code.");
      }
      await pool.query(`DELETE FROM user_two_factor WHERE user_id = $1`, [user_id]);
      sendSecurityAlert(user_id, "two-step sign-in is off", [
        "Two-step sign-in was turned off for your PostNew account. Signing in now needs only your password.",
      ], { device: store.describeDevice(req) });
      return true;
    },
  },
};

module.exports = { resolvers };
