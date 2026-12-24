// Limits for repeated sign-in attempts and code emails.
//
// Counts are kept in memory per key (an email, a login name...), each in a
// sliding window. A server restart clears them; that is acceptable for a
// brake on guessing and email flooding.
const buckets = new Map(); // "<name>:<key>" -> [timestamps]

function sweep(now) {
  if (buckets.size < 5000) return;
  for (const [k, times] of buckets) {
    if (!times.length || times[times.length - 1] < now - 24 * 3600 * 1000) buckets.delete(k);
  }
}

/**
 * Throw a plain message when `key` has used up `max` tries in `windowMs`;
 * otherwise count this try. Keys are compared case-insensitively.
 */
function take(name, key, max, windowMs, message) {
  const now = Date.now();
  sweep(now);
  const k = `${name}:${String(key || "").trim().toLowerCase()}`;
  const times = (buckets.get(k) || []).filter((t) => t > now - windowMs);
  if (times.length >= max) {
    const waitMin = Math.max(1, Math.ceil((times[0] + windowMs - now) / 60000));
    buckets.set(k, times);
    throw new Error(`${message} Please try again in ${waitMin} minute${waitMin === 1 ? "" : "s"}.`);
  }
  times.push(now);
  buckets.set(k, times);
}

/** Forget the tries for `key` (after a successful sign-in). */
function clear(name, key) {
  buckets.delete(`${name}:${String(key || "").trim().toLowerCase()}`);
}

const MIN = 60 * 1000;
const { clientIp } = require("./client-ip");

/** Same as take(), keyed by the visitor's address; skipped when it can't be told. */
function takeIp(name, req, max, windowMs, message) {
  const ip = clientIp(req);
  if (ip) take(name, ip, max, windowMs, message);
}

module.exports = {
  /** 30 shares to unknown emails per user an hour: stops testing which emails have accounts. */
  shareLookupMiss: (userId) =>
    take("share-miss", userId, 30, 60 * MIN, "Too many emails without an account."),
  /** 10 wrong passwords per sign-in name in 15 minutes. */
  loginAttempt: (loginId) =>
    take("login", loginId, 10, 15 * MIN, "Too many sign-in attempts for this account."),
  loginSucceeded: (loginId) => clear("login", loginId),
  /** 5 wrong two-step codes per account in 15 minutes. */
  twoStepAttempt: (userId) =>
    take("two-step", userId, 5, 15 * MIN, "Too many wrong codes."),
  twoStepSucceeded: (userId) => clear("two-step", userId),
  /** True the first time it is asked for `key` within the window (one alert per lock). */
  onceIn: (name, key, windowMs = 15 * MIN) => {
    try {
      take("once-" + name, key, 1, windowMs, "");
      return true;
    } catch {
      return false;
    }
  },
  /** 5 code emails per address per hour (sign-up, resend, password reset together). */
  codeEmail: (email) =>
    take("code-email", email, 5, 60 * MIN, "Too many codes were sent to this email."),
  // Per visitor (network address). Several people can share one address
  // (an office, a mobile network), so these are looser than the ones above.
  /** 30 sign-in tries per visitor in 15 minutes (any accounts). */
  loginFromIp: (req) =>
    takeIp("login-ip", req, 30, 15 * MIN, "Too many sign-in attempts from this network."),
  /** 10 new accounts per visitor per hour. */
  signUpFromIp: (req) =>
    takeIp("sign-up-ip", req, 10, 60 * MIN, "Too many new accounts from this network."),
  /** 10 code emails per visitor per hour (any addresses). */
  codeEmailFromIp: (req) =>
    takeIp("code-ip", req, 10, 60 * MIN, "Too many codes were requested from this network."),
  /** 60 poster-form saves per visitor in 10 minutes. */
  /** 5 opt-out requests per visitor an hour, and 3 a day per number: stops mass opt-outs. */
  optOutFromIp: (req) =>
    takeIp("optout-ip", req, 5, 60 * MIN, "Too many requests. Try again later."),
  optOutForNumber: (mobile) =>
    take("optout-number", mobile, 3, 24 * 60 * MIN, "Too many requests. Try again later."),
  /** 5 data deletion requests per visitor an hour, and 200 a day in all: the list must stay readable. */
  deletionRequest: (req) => {
    takeIp("deletion-ip", req, 5, 60 * MIN, "Too many requests. Try again later.");
    take("deletion-all", "all", 200, 24 * 60 * MIN, "Too many requests. Try again later.");
  },
  trackFromIp: (req) =>
    takeIp("track-ip", req, 60, 10 * MIN, "Too many submissions from this network."),
  /** General ceiling: 600 API requests per visitor per minute. Returns false when over. */
  requestFromIp: (req) => {
    try {
      takeIp("req-ip", req, 600, MIN, "Too many requests.");
      return true;
    } catch {
      return false;
    }
  },
  _reset: () => buckets.clear(),
};
