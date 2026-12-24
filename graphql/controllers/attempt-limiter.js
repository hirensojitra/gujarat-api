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

module.exports = {
  /** 10 wrong passwords per sign-in name in 15 minutes. */
  loginAttempt: (loginId) =>
    take("login", loginId, 10, 15 * MIN, "Too many sign-in attempts for this account."),
  loginSucceeded: (loginId) => clear("login", loginId),
  /** 5 code emails per address per hour (sign-up, resend, password reset together). */
  codeEmail: (email) =>
    take("code-email", email, 5, 60 * MIN, "Too many codes were sent to this email."),
  _reset: () => buckets.clear(),
};
