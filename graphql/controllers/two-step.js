// Two-step sign-in: after the password (or Google), accounts that turned it
// on also enter a code from their authenticator app, or a recovery code.
//
// Every sign-in path calls sessionOrChallenge(). Without two-step sign-in it
// issues the session as before. With it, it issues no session, only a
// five-minute challenge; completeChallenge() turns that and a good code into
// the session.
const jwt = require("jsonwebtoken");
const pool = require("../../database");
const totp = require("./totp");
const store = require("./security-store");
const limiter = require("./attempt-limiter");
const { sendSecurityAlert } = require("./mailer");
const { signSessionToken, getTokenVersion } = require("./session-token");

const secret = () => process.env.JWT_SECRET;
const CHALLENGE_PURPOSE = "two-step";

/**
 * Sign in `user` ({ user_id, role_id, token_version }) or ask for the second step.
 * Returns the AuthPayload fields other than `user`.
 */
async function sessionOrChallenge({ user, rememberMe = false, method, req, requiresPassword = false }) {
  const userId = user.user_id;
  const tokenVersion = user.token_version ?? (await getTokenVersion(userId)) ?? 1;
  if (await store.twoFactorEnabled(userId)) {
    store.logSignIn({ userId, method, outcome: "two-step-needed", req });
    const twoFactorChallenge = jwt.sign(
      { sub: userId, purpose: CHALLENGE_PURPOSE, rm: !!rememberMe, m: method, rp: !!requiresPassword, tv: tokenVersion },
      secret(),
      { expiresIn: "5m" }
    );
    return { token: "", twoFactorRequired: true, twoFactorChallenge, requiresPassword: false };
  }
  const token = await signSessionToken(
    { user_id: userId, role_id: user.role_id },
    rememberMe ? "7d" : "1d",
    tokenVersion
  );
  store.logSignIn({ userId, method, outcome: "success", req });
  return { token, twoFactorRequired: false, twoFactorChallenge: null, requiresPassword };
}

/**
 * Check a code against the account: an authenticator code (each used once) or
 * a recovery code (removed once used). Returns "app" | "recovery" | null.
 */
async function checkSecondStep(userId, code) {
  const row = await store.getTwoFactor(userId);
  if (!row) return null;
  const s = totp.decrypt(row.secret_enc);
  const step = s ? totp.matchStep(s, code) : null;
  if (step !== null) {
    const { rowCount } = await pool.query(
      `UPDATE user_two_factor SET last_step = $2 WHERE user_id = $1 AND last_step < $2`,
      [userId, step]
    );
    return rowCount ? "app" : null; // a code already used is refused
  }
  const hash = totp.hashRecovery(code);
  const { rows } = await pool.query(
    `UPDATE user_two_factor
        SET recovery_hashes = array_remove(recovery_hashes, $2)
      WHERE user_id = $1 AND $2 = ANY(recovery_hashes)
      RETURNING cardinality(recovery_hashes) AS left`,
    [userId, hash]
  );
  if (!rows.length) return null;
  sendSecurityAlert(userId, "a recovery code was used", [
    "A recovery code was used to sign in to your PostNew account.",
    `You have ${rows[0].left} recovery code${rows[0].left === 1 ? "" : "s"} left. You can make new ones in Settings, Security.`,
  ]);
  return "recovery";
}

/** Finish a sign-in that needs the second step. Returns the session fields and user id. */
async function completeChallenge({ challenge, code, req }) {
  let c;
  try {
    c = jwt.verify(challenge, secret());
  } catch {
    throw new Error("This sign-in has expired. Please sign in again.");
  }
  if (c.purpose !== CHALLENGE_PURPOSE || !c.sub) throw new Error("This sign-in has expired. Please sign in again.");
  const userId = c.sub;
  limiter.loginFromIp(req);
  limiter.twoStepAttempt(userId);

  const { rows } = await pool.query(`SELECT role_id, token_version FROM users_info WHERE id = $1`, [userId]);
  if (!rows.length) throw new Error("This sign-in has expired. Please sign in again.");
  // Signed out everywhere (e.g. password reset) since the first step: start again.
  if ((rows[0].token_version ?? 1) !== (c.tv ?? 1)) throw new Error("This sign-in has expired. Please sign in again.");

  if (await store.twoFactorEnabled(userId)) {
    const how = await checkSecondStep(userId, code);
    if (!how) {
      store.logSignIn({ userId, method: c.m, outcome: "wrong-code", req });
      throw new Error("That code didn't work. Check your authenticator app and try again.");
    }
    limiter.twoStepSucceeded(userId);
  }
  const token = await signSessionToken(
    { user_id: userId, role_id: rows[0].role_id },
    c.rm ? "7d" : "1d",
    rows[0].token_version
  );
  store.logSignIn({ userId, method: c.m, outcome: "success", req });
  return { userId, token, twoFactorRequired: false, twoFactorChallenge: null, requiresPassword: !!c.rp };
}

/** REQUIRE_ADMIN_TWO_STEP=on: Owners and Administrators must use two-step sign-in. */
const adminTwoStepRequired = () => /^(on|true|1|yes)$/i.test(String(process.env.REQUIRE_ADMIN_TWO_STEP || ""));
const ADMIN_TWO_STEP_MESSAGE =
  "Turn on two-step sign-in (Settings, Security) to use the admin tools.";

/** True when this admin must turn on two-step sign-in before using admin tools. */
async function adminNeedsTwoStep(userId) {
  return adminTwoStepRequired() && !(await store.twoFactorEnabled(userId));
}

/** Throws for an admin who must turn on two-step sign-in first. */
async function assertAdminTwoStep(userId) {
  if (await adminNeedsTwoStep(userId)) throw new Error(ADMIN_TWO_STEP_MESSAGE);
}

module.exports = {
  ADMIN_TWO_STEP_MESSAGE,
  adminNeedsTwoStep,
  adminTwoStepRequired,
  assertAdminTwoStep,
  checkSecondStep,
  completeChallenge,
  sessionOrChallenge,
};
