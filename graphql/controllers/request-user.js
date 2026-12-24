// Who is making this request: one place for GraphQL and REST routes.
//
// Reads the session cookie (or the older Authorization header) with the full
// check (signature, expiry, "signed out everywhere", 30-day limit), then
// looks up the account's current role. Admin powers need a verified email
// (and two-step sign-in when REQUIRE_ADMIN_TWO_STEP is on): until then the
// account counts as the lowest role, VIEWER.
//
// Returns { userid, role, email_verified } or null when not signed in.
const pool = require("../../database");
const sessionToken = require("./session-token");
const twoStep = require("./two-step");

async function getUserWithRoleById(userId) {
  const { rows } = await pool.query(
    `SELECT ui.id AS userid, r.code AS role, ui.token_version
       FROM users_info ui
       JOIN roles r ON ui.role_id = r.id
      WHERE ui.id = $1
      LIMIT 1`,
    [userId]
  );
  return rows[0];
}

async function userFromRequest(req) {
  const token = sessionToken.tokenFromRequest(req);
  if (!token) return null;
  try {
    const payload = await sessionToken.verifySessionToken(token);
    const row = await getUserWithRoleById(payload.user_id);
    if (!row) return null;
    const isAdminRole = row.role === "OWNER" || row.role === "ADMINISTRATOR";
    const blocked =
      !payload.email_verified ||
      (isAdminRole && (await twoStep.adminNeedsTwoStep(payload.user_id)));
    return {
      userid: row.userid,
      role: blocked ? "VIEWER" : row.role,
      email_verified: payload.email_verified,
    };
  } catch (err) {
    if (err.name !== "SessionError") console.warn("Session check failed:", err.message);
    return null;
  }
}

/** Express middleware: sets req.user from the session, or answers 401. */
async function requireUser(req, res, next) {
  try {
    const user = await userFromRequest(req);
    if (!user) return res.status(401).json({ error: "Please sign in." });
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

module.exports = { getUserWithRoleById, userFromRequest, requireUser };
