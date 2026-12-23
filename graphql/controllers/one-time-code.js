// One-time codes (email verification, password reset).
//
// The 6-digit code is only ever sent by email. The token handed to the browser
// holds a keyed hash of it (HMAC with the server secret), never the code, so
// reading the token reveals nothing. Each token allows a few wrong guesses and
// one successful use.
const crypto = require("crypto");

const MAX_WRONG_GUESSES = 5;
const CODE_LIFETIME_MS = 15 * 60 * 1000;

// Guess counts per token. In memory: a server restart forgives earlier wrong
// guesses, but tokens still expire after 15 minutes.
const attempts = new Map(); // code_id -> { wrong, used, expiresAt }

function newCode() {
  return crypto.randomInt(100000, 1000000).toString();
}

function hashCode(purpose, userId, code) {
  return crypto
    .createHmac("sha256", process.env.JWT_SECRET)
    .update(`${purpose}:${userId}:${String(code).trim()}`)
    .digest("hex");
}

/** Claims to put in the code token instead of the code itself. */
function codeClaims(purpose, userId, code) {
  return { purpose, code_hash: hashCode(purpose, userId, code), code_id: crypto.randomUUID() };
}

function sweep(now) {
  for (const [id, a] of attempts) if (a.expiresAt < now) attempts.delete(id);
}

/**
 * Check a code typed by the user against a verified token payload.
 * Throws an Error with a plain message when it does not match.
 */
function checkCode(payload, purpose, userId, code) {
  if (payload.purpose !== purpose || !payload.code_hash || !payload.code_id) {
    throw new Error("This code has expired. Please request a new one.");
  }
  const now = Date.now();
  sweep(now);
  const state = attempts.get(payload.code_id) || { wrong: 0, used: false, expiresAt: now + CODE_LIFETIME_MS };
  if (state.used) throw new Error("This code was already used. Please request a new one.");
  if (state.wrong >= MAX_WRONG_GUESSES) {
    throw new Error("Too many wrong codes. Please request a new one.");
  }

  const expected = Buffer.from(payload.code_hash, "hex");
  const given = Buffer.from(hashCode(purpose, userId, code), "hex");
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) {
    state.wrong += 1;
    attempts.set(payload.code_id, state);
    const left = MAX_WRONG_GUESSES - state.wrong;
    throw new Error(
      left > 0
        ? `Incorrect code. ${left} ${left === 1 ? "try" : "tries"} left.`
        : "Too many wrong codes. Please request a new one."
    );
  }
  state.used = true;
  attempts.set(payload.code_id, state);
}

module.exports = { newCode, codeClaims, checkCode, MAX_WRONG_GUESSES };
