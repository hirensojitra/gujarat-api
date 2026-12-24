// src/graphql/resolvers/resetPassword.resolvers.js

const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const pool = require("../../database");
const { signSessionToken, verifyRequest } = require("../controllers/session-token");
const twoStep = require("../controllers/two-step");
const store = require("../controllers/security-store");
const { sendSecurityAlert } = require("../controllers/mailer");
const { newCode, codeClaims, checkCode } = require("../controllers/one-time-code");
const { passwordProblem } = require("./account.resolvers");
const limiter = require("../controllers/attempt-limiter");
const nodemailer = require("nodemailer");
const crypto = require("crypto");
const TOKEN_TTL = "7d"; // change in one place
const GET_USER_BY_ID_SQL = `
SELECT
  ui.id              AS user_id,
  ui.pass_key,
  ui.firstname, ui.middlename, ui.lastname,
  ui.number, ui.number_verified,
  ui.role_id,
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


const JWT_SECRET = process.env.JWT_SECRET;

// Mailer setup (same as your register flow)
const transporter = nodemailer.createTransport({
  service: "gmail",
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASSWORD,
  },
});

/** Helper: generate & send OTP, return { token, expiresAt } */
async function sendResetOtp(email, userId, req) {
  limiter.codeEmailFromIp(req);
  limiter.codeEmail(email);
  const otp = newCode();
  // The token holds only a keyed hash of the code; the code itself goes by email.
  const token = jwt.sign({ userId, email, ...codeClaims("reset-password", userId, otp) }, JWT_SECRET, {
    expiresIn: "15m",
  });
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

  await transporter.sendMail({
    from: process.env.EMAIL_USER,
    to: email,
    subject: "Your Password Reset OTP Code",
    html: `
      <p>You requested a password reset. Your OTP is: <strong>${otp}</strong></p>
      <p>It expires in 15 minutes.</p>
    `,
  });

  return { token, expiresAt };
}

/** Same answer, limits and roughly the same delay as sendResetOtp, but no email. */
async function decoyResetOtp(email, req) {
  limiter.codeEmailFromIp(req);
  limiter.codeEmail(email);
  const fakeUserId = crypto.randomUUID();
  const token = jwt.sign(
    { userId: fakeUserId, email, ...codeClaims("reset-password", fakeUserId, newCode()) },
    JWT_SECRET,
    { expiresIn: "15m" }
  );
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
  await new Promise((resolve) => setTimeout(resolve, 400 + crypto.randomInt(800)));
  return { reset_otp_token: token, otp_expires_at: expiresAt };
}

const resolvers = {
  Mutation: {
    // ─── Step 1: requestPasswordReset ────────────────────────
    async requestPasswordReset(_, { email }, { req } = {}) {
      // ensure the email exists
      const { rows, rowCount } = await pool.query(
        `SELECT user_id FROM user_emails
           WHERE LOWER(email)=LOWER($1)
             AND is_primary=TRUE`,
        [email]
      );
      if (!rowCount) {
        // Answer as if the email had an account, so this can't be used to
        // find out which emails are registered. The token is for a random
        // user id with a code nobody received: every guess is a wrong code.
        return decoyResetOtp(email, req);
      }
      const userId = rows[0].user_id;

      // generate & send the OTP
      const { token: reset_otp_token, expiresAt: otp_expires_at } =
        await sendResetOtp(email, userId, req);

      return { reset_otp_token, otp_expires_at };
    },

    // ─── Step 2: resetPasswordByOtp ─────────────────────────
    async resetPasswordByOtp(_, { token, otp_code, new_pass_key }, { req } = {}) {
      // 1) verify the OTP token
      let payload;
      try {
        payload = jwt.verify(token, JWT_SECRET);
      } catch (err) {
        throw new Error("Invalid or expired reset OTP token.");
      }

      const { userId } = payload;
      if (payload.purpose !== "reset-password") throw new Error("Invalid or expired reset OTP token.");
      // Check the new password first, so a rejected password doesn't use up the code.
      const problem = passwordProblem(new_pass_key);
      if (problem) throw new Error(problem);
      checkCode(payload, "reset-password", userId, otp_code);

      // 2) hash & update the new password; signs out every device
      const newHash = await bcrypt.hash(new_pass_key, 10);
      await pool.query(
        `UPDATE users_info
            SET pass_key = $1, token_version = token_version + 1
          WHERE id = $2`,
        [newHash, userId]
      );
      // The code came to this address, so the address is proven.
      await pool.query(
        `UPDATE user_emails SET is_verified = TRUE WHERE user_id = $1 AND is_primary = TRUE`,
        [userId]
      );

      // 3) fetch the user & issue a real AuthPayload
      const { rows, rowCount } = await pool.query(GET_USER_BY_ID_SQL, [userId]);
      if (!rowCount) {
        throw new Error("User not found after password reset.");
      }
      const userRow = rows[0];
      sendSecurityAlert(userId, "your password was reset", [
        "The password for your PostNew account was reset with a code sent to this email. All devices were signed out.",
      ], { device: store.describeDevice(req) });
      // Two-step sign-in still applies: the code from email isn't enough.
      const result = await twoStep.sessionOrChallenge({
        user: { user_id: userId, role_id: userRow.role_id },
        method: "reset",
        req,
      });
      return { ...result, user: normaliseUser(userRow) };
    },
    // Changing the password while signed in is changePassword (account.resolvers.js).
  },
};

module.exports = { resolvers };
