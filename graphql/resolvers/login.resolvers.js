/* resolvers/user.resolvers.js ------------------------------------------- */
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const pool = require("../../database");
const { signSessionToken, isTokenCurrent } = require("../controllers/session-token");
const limiter = require("../controllers/attempt-limiter");

const JWT_SECRET = process.env.JWT_SECRET;
const TOKEN_TTL = "7d"; // change in one place
const REFRESH_CUSHION_SEC = 24 * 60 * 60; // refresh if <24 h remain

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

function signToken(u, rememberMe = false) {
  return signSessionToken(u, rememberMe ? "7d" : "1d", u.token_version);
}

/* ───────────────────────── resolvers ──────────────────────────────────── */
const resolvers = {
  Mutation: {
    // Sign in with an email address or an active username.
    async login(_, { input: { login_id, pass_key, rememberMe } }) {
      const loginId = String(login_id || "").trim();
      if (!loginId || typeof pass_key !== "string" || !pass_key) {
        throw new Error("Invalid email or password.");
      }
      limiter.loginAttempt(loginId);
      const { rows, rowCount } = await pool.query(LOGIN_SQL, [loginId]);
      if (!rowCount) throw new Error("Invalid email or password.");
      const u = rows[0];
      // Accounts made with Google have no password until the user sets one.
      const match = !!u.pass_key && (await bcrypt.compare(pass_key, u.pass_key));
      if (!match) throw new Error("Invalid email or password.");
      limiter.loginSucceeded(loginId);
      return {
        token: await signToken(u, rememberMe),
        user: normaliseUser(u),
      };
    },
  },

  Query: {
    async validateToken(_, { token }, { req }) {
      let jwtToken = token;
      if (!jwtToken && req?.headers.authorization?.startsWith("Bearer ")) {
        jwtToken = req.headers.authorization.split(" ")[1];
      }
      if (!jwtToken) return null;

      let decoded;
      try {
        decoded = jwt.verify(jwtToken, JWT_SECRET);
      } catch (err) {
        if (err.name === "TokenExpiredError") return null;
        throw err;
      }

      const { rows, rowCount } = await pool.query(GET_USER_BY_ID_SQL, [
        decoded.user_id,
      ]);
      if (!rowCount) return null;

      const u = rows[0];
      // Signed out by "sign out of all devices" or a password change
      if (!isTokenCurrent(decoded, u.token_version)) return null;

      // Calculate original token validity to preserve rememberMe flag
      const iat = decoded.iat || 0;
      const exp = decoded.exp || 0;
      const diffDays = (exp - iat) / (60 * 60 * 24);
      const rememberMe = diffDays > 2; // typically 7 days if true, 1 day if false

      return {
        token: await signToken(u, rememberMe),
        user: normaliseUser(u),
      };
    },
    async hasRole(_, { user_id, role_code }) {
      const query = `SELECT 1 FROM users_info u JOIN roles r ON u.role_id = r.id WHERE u.id = $1 AND r.code = $2 LIMIT 1`;
      const { rowCount } = await pool.query(query, [user_id, role_code]);
      return rowCount > 0;
    },
  },
};

module.exports = { resolvers, GET_USER_BY_ID_SQL, normaliseUser };
