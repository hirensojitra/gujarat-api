// src/graphql/resolvers/auth.resolvers.js
const { OAuth2Client } = require("google-auth-library");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const { v4: uuidv4 } = require("uuid");
const pool = require("../../database");
const { signSessionToken, verifyRequest } = require("../controllers/session-token");
const { newCode, codeClaims, checkCode } = require("../controllers/one-time-code");
const { passwordProblem } = require("./account.resolvers");
const limiter = require("../controllers/attempt-limiter");
const twoStep = require("../controllers/two-step");
const store = require("../controllers/security-store");
const { sendSecurityAlert } = require("../controllers/mailer");

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const nodemailer = require("nodemailer");

// Config
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const JWT_SECRET = process.env.JWT_SECRET;
const TOKEN_TTL = process.env.TOKEN_TTL || "1d";
const DEFAULT_ROLE_ID = process.env.DEFAULT_ROLE_ID || "4ef32db9";

// Pre-built queries
const GET_USER_BY_ID_SQL = `
SELECT
  ui.id AS user_id,
  ui.pass_key,
  ui.firstname, ui.middlename, ui.lastname,
  ui.number, ui.number_verified,
  ui.role_id,
  ue.email, ue.is_verified AS email_verified,
  uu.username,
  ui.birthday,
  ui.gender,
  ui.marital_status,
  lang.id AS language_id,
  lang.name AS language_name
FROM users_info ui
JOIN user_emails ue ON ue.user_id = ui.id AND ue.is_primary = TRUE
LEFT JOIN user_usernames uu ON uu.user_id = ui.id AND uu.status = 'active'
LEFT JOIN languages lang ON ui.language_id = lang.id
WHERE ui.id = $1
LIMIT 1;
`;

// Helpers
const client = new OAuth2Client(GOOGLE_CLIENT_ID);

const transporter = nodemailer.createTransport({
  service: "gmail",
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASSWORD,
  },
});

const formatDate = (date = new Date()) => date.toISOString().split("T")[0];

function normalizeUser(r) {
  const clean = (v) => (v && !/^unknown/i.test(v) ? v : null);
  return {
    id: r.user_id,
    firstname: clean(r.firstname),
    middlename: clean(r.middlename),
    lastname: clean(r.lastname),
    number: clean(r.number),
    number_verified: r.number_verified,
    role_id: r.role_id,
    email: r.email,
    email_verified: r.email_verified,
    username: r.username || null,
    birthday: r.birthday ? formatDate(new Date(r.birthday)) : null,
    gender: r.gender?.toUpperCase() || null,
    marital_status: r.marital_status?.toUpperCase() || null,
    language: {
      id: r.language_id,
      name: r.language_name,
    },
  };
}

function signJwt(payload, expiresIn = TOKEN_TTL) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn });
}

async function sendOtp(email, userId, req) {
  limiter.codeEmailFromIp(req);
  limiter.codeEmail(email);
  const otp = newCode();
  // The token holds only a keyed hash of the code; the code itself goes by email.
  const token = signJwt({ userId, email, ...codeClaims("verify-email", userId, otp) }, "15m");
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

  await transporter.sendMail({
    from: process.env.EMAIL_USER,
    to: email,
    subject: "Your Email Verification OTP Code",
    html: `<p>Your OTP Code is: <strong>${otp}</strong></p><p>Valid for 15 minutes.</p>`,
  });

  return { token, expiresAt };
}

async function findUserByEmail(email) {
  const { rows } = await pool.query(
    `SELECT ui.id, ui.pass_key, ui.role_id FROM users_info ui
     JOIN user_emails ue ON ue.user_id = ui.id AND ue.is_primary = TRUE
     WHERE LOWER(ue.email) = LOWER($1)`,
    [email]
  );
  return rows[0] || null;
}

const resolvers = {
  Mutation: {
    // New accounts always get the default role: a role sent by the caller is ignored.
    async register(_, { input: { email, pass_key } }, { req } = {}) {
      const role_id = DEFAULT_ROLE_ID;
      const lowerEmail = String(email || "").trim().toLowerCase();
      if (!EMAIL_RE.test(lowerEmail) || lowerEmail.length > 254) {
        throw new Error("Enter a valid email address.");
      }
      const problem = passwordProblem(pass_key);
      if (problem) throw new Error(problem);
      limiter.signUpFromIp(req);
      const { rowCount } = await pool.query(
        `SELECT 1 FROM user_emails WHERE LOWER(email)=LOWER($1)`,
        [lowerEmail]
      );
      if (rowCount) throw new Error("Email already registered.");

      const userId = uuidv4().replace(/-/g, "");
      const passHash = await bcrypt.hash(pass_key, 10);
      await pool.query(
        `INSERT INTO users_info (id, pass_key, role_id, number, created_at)
         VALUES ($1,$2,$3,$4,NOW())`,
        [userId, passHash, role_id, `unknown-${Date.now()}`]
      );

      await pool.query(
        `INSERT INTO user_emails (user_id,email,is_primary,is_verified,created_at)
         VALUES ($1,$2,TRUE,FALSE,NOW())`,
        [userId, lowerEmail]
      );

      const { token: email_otp_token, expiresAt: otp_expires_at } =
        await sendOtp(lowerEmail, userId, req);
      return {
        token: "",
        user_id: userId,
        role_id,
        username: null,
        is_email_verified: false,
        email_otp_token,
        otp_expires_at,
      };
    },

    async verifyEmailOtp(_, { token, otp_code }, { req } = {}) {
      let payload;
      try {
        payload = jwt.verify(token, JWT_SECRET);
      } catch {
        throw new Error("Invalid or expired OTP token.");
      }
      const { userId } = payload;
      checkCode(payload, "verify-email", userId, otp_code);

      await pool.query(
        `UPDATE user_emails SET is_verified = TRUE WHERE user_id = $1 AND is_primary = TRUE`,
        [userId]
      );
      const { rows, rowCount } = await pool.query(GET_USER_BY_ID_SQL, [userId]);
      if (!rowCount) throw new Error("User not found after verification.");

      const userObj = normalizeUser(rows[0]);
      const result = await twoStep.sessionOrChallenge({
        user: { user_id: userId, role_id: rows[0].role_id },
        rememberMe: TOKEN_TTL === "7d",
        method: "email-code",
        req,
      });
      return { ...result, user: userObj };
    },

    async resendEmailOtp(_, { email }, { req } = {}) {
      const lowerEmail = email.toLowerCase();
      const { rows, rowCount } = await pool.query(
        `SELECT user_id FROM user_emails WHERE LOWER(email)=LOWER($1) AND is_primary=TRUE`,
        [lowerEmail]
      );
      if (!rowCount) throw new Error("Email not found.");

      const userId = rows[0].user_id;
      // Anyone can ask for a code, so never touch an address that is already verified.
      const { rows: state } = await pool.query(
        `SELECT is_verified FROM user_emails WHERE user_id = $1 AND is_primary = TRUE`,
        [userId]
      );
      if (state[0]?.is_verified) throw new Error("This email is already verified. Please sign in.");
      const { token: email_otp_token, expiresAt: otp_expires_at } =
        await sendOtp(lowerEmail, userId, req);
      return { email_otp_token, otp_expires_at };
    },

    async googleAuth(_, { idToken, rememberMe }, { req } = {}) {
      const ticket = await client.verifyIdToken({
        idToken,
        audience: GOOGLE_CLIENT_ID,
      });
      const { email, email_verified, given_name, family_name,picture } = ticket.getPayload();
      if (!email_verified) throw new Error("Google email not verified");

      const lowerEmail = email.toLowerCase();
      let user = await findUserByEmail(lowerEmail);
      const existing = !!user;
      if (user) {
        // Google has just proved this address. If our account for it was never
        // verified, its password was set by someone who never proved the address
        // (maybe not the owner): drop that password and end its sessions, so only
        // the real owner gets in. They set a new password next.
        const { rows: v } = await pool.query(
          `SELECT is_verified FROM user_emails WHERE user_id = $1 AND is_primary = TRUE`,
          [user.id]
        );
        if (v.length && !v[0].is_verified) {
          await pool.query(
            `UPDATE user_emails SET is_verified = TRUE WHERE user_id = $1 AND is_primary = TRUE`,
            [user.id]
          );
          await pool.query(
            `UPDATE users_info SET pass_key = '', token_version = token_version + 1 WHERE id = $1`,
            [user.id]
          );
          user = { ...user, pass_key: "" };
        }
      }
      if (!user) {
        const userId = uuidv4().replace(/-/g, "");
        // No password yet: the user sets one next. An empty password never matches at sign-in.
        const noPassword = "";
        await pool.query(
          `INSERT INTO users_info (id, pass_key, role_id, number, firstname, lastname,image, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())`,
          [userId, noPassword, DEFAULT_ROLE_ID, `unknown-${Date.now()}`, given_name || "Unknown", family_name || "Unknown", picture || null]
        );
        await pool.query(
          `INSERT INTO user_emails (user_id,email,is_primary,is_verified,created_at)
           VALUES ($1,$2,TRUE,TRUE,NOW())`,
          [userId, lowerEmail]
        );
        user = { id: userId, pass_key: "", role_id: DEFAULT_ROLE_ID };
      }
      const hasPassword = !!user.pass_key; // true if pass_key is a non‐empty string
      const requiresPassword = !hasPassword; // true if they still need to set one
      const { rows, rowCount } = await pool.query(GET_USER_BY_ID_SQL, [
        user.id,
      ]);
      if (!rowCount) throw new Error("User not found after verification.");
      const userObj = normalizeUser(rows[0]);
      // An account that had a password, signing in with Google the first time.
      if (existing && !(await store.hasEarlierSignIn(user.id, "google"))) {
        sendSecurityAlert(user.id, "first sign-in with Google", [
          "Your PostNew account was signed in to with Google for the first time.",
        ], { device: store.describeDevice(req) });
      }
      // Same lifetimes as email/password sign-in: 7 days with "Remember me", else 1 day.
      const result = await twoStep.sessionOrChallenge({
        user: { user_id: user.id, role_id: rows[0].role_id || user.role_id },
        rememberMe,
        method: "google",
        req,
        requiresPassword,
      });
      return { ...result, user: userObj };
    },
    // After Google sign-up: the signed-in user sets their first password.
    async setPassword(_, { userId, newPassword }, { req }) {
      const { user_id } = await verifyRequest(req);
      if (userId !== user_id) throw new Error("You can only set your own password.");
      const problem = passwordProblem(newPassword);
      if (problem) throw new Error(problem);
      const { rows: current } = await pool.query(
        `SELECT pass_key FROM users_info WHERE id = $1`,
        [user_id]
      );
      if (!current.length) throw new Error("User not found");
      if (current[0].pass_key) {
        throw new Error("Your account already has a password. To change it, go to My Account > Login & security.");
      }
      const hash = await bcrypt.hash(newPassword, 10);
      await pool.query(
        `UPDATE users_info SET pass_key = $1 WHERE id = $2 AND pass_key = ''`,
        [hash, user_id]
      );
      const { rows, rowCount } = await pool.query(GET_USER_BY_ID_SQL, [userId]);
      if (!rowCount) throw new Error("User not found");
      return {
        // With the role, so pages for admins and owners keep working after this.
        token: await signSessionToken({ user_id: userId, role_id: rows[0].role_id }, TOKEN_TTL),
        user: normalizeUser(rows[0]),
      };
    },
  },
};

module.exports = { resolvers };
