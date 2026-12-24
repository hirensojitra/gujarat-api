// Sign-in (session) tokens.
//
// Every session token carries `tv`, the user's users_info.token_version at the
// time it was issued. Raising token_version ("sign out of all devices",
// password change) makes every older token stop working. Tokens issued before
// this existed have no `tv` and count as version 1, the column's default.
//
// Tokens also carry `at`, the time the user actually signed in. A session is
// renewed while it is used, but never past MAX_SESSION_DAYS after `at`.
//
// Where the token lives: the server puts it in the `pn_session` cookie, which
// is HttpOnly (page scripts can't read it, so an injected script can't steal
// it). The browser sends it back by itself. The older way, a token the page
// keeps and sends as "Authorization: Bearer", still works while open pages and
// saved sessions move over; see SESSION_BODY_TOKENS below.
const jwt = require("jsonwebtoken");
const { AsyncLocalStorage } = require("async_hooks");
const pool = require("../../database");
const allowedOrigins = require("./allowed-origins");

const secret = () => process.env.JWT_SECRET;

const COOKIE = "pn_session";
const MAX_SESSION_DAYS = 30;
const MAX_SESSION_SEC = MAX_SESSION_DAYS * 86400;

// The request being handled, so issuing a token can also set the cookie.
const requestStore = new AsyncLocalStorage();
/** Express middleware: remember req/res for the rest of this request. */
function sessionContext(req, res, next) {
  requestStore.run({ req, res }, next);
}

class SessionError extends Error {
  constructor(message) {
    super(message);
    this.name = "SessionError";
  }
}

/** token_version and email check for a user, or null when there is no such user. */
async function getUserSessionState(userId) {
  if (!userId) return null;
  const { rows } = await pool.query(
    `SELECT ui.token_version, COALESCE(ue.is_verified, FALSE) AS email_verified
       FROM users_info ui
       LEFT JOIN user_emails ue ON ue.user_id = ui.id AND ue.is_primary = TRUE
      WHERE ui.id = $1`,
    [userId]
  );
  return rows[0] || null;
}

async function getTokenVersion(userId) {
  const state = await getUserSessionState(userId);
  return state ? state.token_version : null;
}

function isTokenCurrent(payload, tokenVersion) {
  if (tokenVersion === null || tokenVersion === undefined) return false;
  return (payload.tv ?? 1) === tokenVersion;
}

/** When the user signed in (seconds), for tokens with or without `at`. */
function authTimeOf(payload) {
  return payload.at || payload.iat || 0;
}

const LIFETIME_SEC = { "1d": 86400, "7d": 7 * 86400 };
function toSeconds(expiresIn) {
  if (typeof expiresIn === "number") return expiresIn;
  if (LIFETIME_SEC[expiresIn]) return LIFETIME_SEC[expiresIn];
  const m = /^(\d+)([smhd])$/.exec(String(expiresIn));
  if (!m) return 86400;
  return Number(m[1]) * { s: 1, m: 60, h: 3600, d: 86400 }[m[2]];
}

/**
 * True for local development over plain http, where a Secure cookie would be
 * dropped. Decided from the page's own address (Origin) when there is one: the
 * API itself may see 127.0.0.1 behind the web server even on the live site.
 */
function isLocalRequest(req) {
  const origin = String(req?.headers?.origin || "");
  if (origin) return origin.startsWith("http://");
  const host = String(req?.headers?.["x-forwarded-host"] || req?.headers?.host || "");
  return /^(localhost|127\.0\.0\.1|192\.168\.|10\.)/.test(host) && req?.headers?.["x-forwarded-proto"] !== "https";
}

function cookieOptions(req, maxAgeSec) {
  return {
    httpOnly: true,
    // Over plain http (local development) a Secure cookie would be dropped.
    secure: !isLocalRequest(req),
    // www.postnew.in and api.postnew.in are the same site, so Lax still sends it.
    sameSite: "lax",
    path: "/",
    ...(maxAgeSec !== undefined ? { maxAge: maxAgeSec * 1000 } : {}),
  };
}

/** Put a session token in the cookie of the current response (if there is one). */
function setSessionCookie(token, maxAgeSec) {
  const store = requestStore.getStore();
  if (!store || !store.res || store.res.headersSent) return;
  store.res.cookie(COOKIE, token, cookieOptions(store.req, maxAgeSec));
}

/** Remove the session cookie (sign out on this device). */
function clearSessionCookie(res, req) {
  const store = requestStore.getStore();
  const r = res || store?.res;
  if (!r || r.headersSent) return;
  r.clearCookie(COOKIE, cookieOptions(req || store?.req));
}

/**
 * Sign a session token and put it in the response's cookie.
 * `authTime` is when the user signed in: leave it out for a new sign-in, pass
 * the current token's for a renewed one, so renewals can't extend a session
 * past MAX_SESSION_DAYS.
 */
async function signSessionToken({ user_id, role_id }, expiresIn = "1d", tokenVersion, authTime) {
  const tv = tokenVersion ?? (await getTokenVersion(user_id)) ?? 1;
  const now = Math.floor(Date.now() / 1000);
  const at = authTime || now;
  const left = at + MAX_SESSION_SEC - now;
  if (left <= 60) throw new SessionError("Your session has expired. Please sign in again.");
  const lifetime = Math.min(toSeconds(expiresIn), left);
  const token = jwt.sign({ user_id, role_id, is_email_verified: true, tv, at }, secret(), {
    expiresIn: lifetime,
  });
  setSessionCookie(token, lifetime);
  return token;
}

/** Lifetime of an existing token, so a re-issued token keeps "Remember me". */
function lifetimeOf(payload) {
  const days = ((payload.exp || 0) - (payload.iat || 0)) / 86400;
  return days > 2 ? "7d" : "1d";
}

/** The token from an Authorization header ("Bearer x" or a bare JWT). */
function tokenFromHeader(header = "") {
  if (header.startsWith("Bearer ")) {
    const t = header.slice(7).trim();
    return t && t !== "null" && t !== "undefined" ? t : null;
  }
  if (header.split(".").length === 3) return header;
  return null;
}

function readCookie(req, name) {
  const raw = req?.headers?.cookie || "";
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * True when the request may use the sign-in cookie. A browser sends cookies by
 * itself, so a page on another site could make it send ours: only requests
 * from our own sites (Origin header) count. Plain GETs without an Origin
 * (images, links) are allowed; they don't change anything.
 */
function cookieAllowed(req) {
  const origin = req?.headers?.origin;
  if (origin) return allowedOrigins.includes(origin);
  const method = String(req?.method || "GET").toUpperCase();
  return method === "GET" || method === "HEAD";
}

/** The session token sent with a request: the cookie first, then the older header. */
function tokenFromRequest(req) {
  const fromCookie = readCookie(req, COOKIE);
  if (fromCookie && cookieAllowed(req)) return fromCookie;
  return tokenFromHeader(req?.headers?.authorization || "");
}

/**
 * Verify a session token: signature, expiry, token version and the 30-day limit.
 * Throws SessionError with a plain message when it is not valid. The payload
 * gets `email_verified` from the database.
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
  if (Math.floor(Date.now() / 1000) - authTimeOf(payload) > MAX_SESSION_SEC) {
    throw new SessionError("Your session has expired. Please sign in again.");
  }
  const state = await getUserSessionState(userId);
  if (!state || !isTokenCurrent(payload, state.token_version)) {
    throw new SessionError("You were signed out. Please sign in again.");
  }
  payload.email_verified = !!state.email_verified;
  return payload;
}

/** Verify the session sent with a request (GraphQL `req` or Express `req`). */
function verifyRequest(req) {
  return verifySessionToken(tokenFromRequest(req));
}

/** Like verifyRequest, but the account's email must be verified too. */
async function verifyRequestVerified(req) {
  const payload = await verifyRequest(req);
  if (!payload.email_verified) {
    throw new SessionError("Please verify your email address first.");
  }
  return payload;
}

/**
 * Whether session tokens may also be returned in GraphQL responses (the older
 * way, for pages still running the previous version of the website).
 *   SESSION_BODY_TOKENS=legacy (default): yes, unless the page says it uses the
 *     cookie (header X-Session-Cookie: 1). Current pages always say so.
 *   SESSION_BODY_TOKENS=off: never. Use this once older pages are gone (a week
 *     after this deploy): then even an injected script can't get a token.
 */
function bodyTokensAllowed(req) {
  const mode = String(process.env.SESSION_BODY_TOKENS || "legacy").toLowerCase();
  if (mode === "on") return true;
  if (mode === "off") return false;
  return req?.headers?.["x-session-cookie"] !== "1";
}

/** Apollo plugin: blank `token` fields in responses when body tokens are not allowed. */
const stripBodyTokensPlugin = {
  async requestDidStart({ request, context }) {
    return {
      async willSendResponse({ response }) {
        if (bodyTokensAllowed(context?.req) || !response?.data) return;
        const strip = (v) => {
          if (Array.isArray(v)) v.forEach(strip);
          else if (v && typeof v === "object") {
            for (const k of Object.keys(v)) {
              if (k === "token" && typeof v[k] === "string" && v[k].split(".").length === 3) v[k] = "";
              else strip(v[k]);
            }
          }
        };
        strip(response.data);
      },
    };
  },
};

module.exports = {
  COOKIE,
  MAX_SESSION_DAYS,
  SessionError,
  authTimeOf,
  bodyTokensAllowed,
  clearSessionCookie,
  cookieAllowed,
  getTokenVersion,
  isTokenCurrent,
  lifetimeOf,
  sessionContext,
  signSessionToken,
  stripBodyTokensPlugin,
  tokenFromHeader,
  tokenFromRequest,
  verifyRequest,
  verifyRequestVerified,
  verifySessionToken,
};
