// Sign-in (session) tokens.
//
// Every session token carries `tv`, the user's users_info.token_version at the
// time it was issued. Raising token_version ("sign out of all devices",
// password change) makes every older token stop working. Tokens issued before
// this existed have no `tv` and count as version 1, the column's default.
const jwt = require("jsonwebtoken");
const pool = require("../../database");

const secret = () => process.env.JWT_SECRET;

class SessionError extends Error {
  constructor(message) {
    super(message);
    this.name = "SessionError";
  }
}

async function getTokenVersion(userId) {
  if (!userId) return null;
  const { rows } = await pool.query(
    "SELECT token_version FROM users_info WHERE id = $1",
    [userId]
  );
  return rows.length ? rows[0].token_version : null;
}

function isTokenCurrent(payload, tokenVersion) {
  if (tokenVersion === null || tokenVersion === undefined) return false;
  return (payload.tv ?? 1) === tokenVersion;
}

/** Sign a session token. Looks up the current token_version unless given. */
async function signSessionToken({ user_id, role_id }, expiresIn = "1d", tokenVersion) {
  const tv = tokenVersion ?? (await getTokenVersion(user_id)) ?? 1;
  return jwt.sign({ user_id, role_id, is_email_verified: true, tv }, secret(), {
    expiresIn,
  });
}

/** Lifetime of an existing token, so a re-issued token keeps "Remember me". */
function lifetimeOf(payload) {
  const days = ((payload.exp || 0) - (payload.iat || 0)) / 86400;
  return days > 2 ? "7d" : "1d";
}

/** The token from an Authorization header ("Bearer x" or a bare JWT). */
function tokenFromHeader(header = "") {
  if (header.startsWith("Bearer ")) return header.slice(7);
  if (header.split(".").length === 3) return header;
  return null;
}

/**
 * Verify a session token: signature, expiry and token version.
 * Throws SessionError with a plain message when it is not valid.
 */
async function verifySessionToken(token) {
  if (!token) throw new SessionError("Not signed in.");
  let payload;
  try {
    payload = jwt.verify(token, secret());
  } catch (err) {
    throw new SessionError(
      err.name === "TokenExpiredError"
        ? "Your session has expired. Please sign in again."
        : "Invalid session. Please sign in again."
    );
  }
  const userId = payload.user_id;
  if (!userId) throw new SessionError("Invalid session. Please sign in again.");
  if (!isTokenCurrent(payload, await getTokenVersion(userId))) {
    throw new SessionError("You were signed out. Please sign in again.");
  }
  return payload;
}

/** Verify the token sent with a request (GraphQL `req` or Express `req`). */
function verifyRequest(req) {
  return verifySessionToken(tokenFromHeader(req?.headers?.authorization || ""));
}

module.exports = {
  SessionError,
  getTokenVersion,
  isTokenCurrent,
  signSessionToken,
  lifetimeOf,
  tokenFromHeader,
  verifySessionToken,
  verifyRequest,
};
