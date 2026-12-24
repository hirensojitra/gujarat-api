const pool = require("../database");
const { verifyRequest, verifyRequestVerified } = require("../graphql/controllers/session-token");

/**
 * Express middleware: lets the request through only for a signed-in
 * Administrator or Owner (same rule as ensureAdmin in the GraphQL resolvers).
 * 401 when not signed in or the session ended, 403 for other roles.
 */
async function requireAdmin(req, res, next) {
  let payload;
  try {
    payload = await verifyRequestVerified(req);
  } catch (err) {
    return res.status(401).json({ error: err.message || "Not signed in." });
  }
  try {
    const { rows } = await pool.query(
      `SELECT r.code
         FROM users_info ui
         JOIN roles r ON ui.role_id = r.id
        WHERE ui.id = $1`,
      [payload.user_id]
    );
    const code = rows[0] && rows[0].code;
    if (code !== "ADMINISTRATOR" && code !== "OWNER") {
      return res.status(403).json({ error: "Administrator or Owner role required." });
    }
    const twoStep = require("../graphql/controllers/two-step");
    if (await twoStep.adminNeedsTwoStep(payload.user_id)) {
      return res.status(403).json({ error: twoStep.ADMIN_TWO_STEP_MESSAGE });
    }
    req.user = payload;
    return next();
  } catch (err) {
    console.error("requireAdmin:", err);
    return res.status(500).json({ error: "Internal Server Error" });
  }
}

module.exports = requireAdmin;
