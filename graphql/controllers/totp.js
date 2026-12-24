// Authenticator-app codes (TOTP, RFC 6238: 6 digits, 30 seconds, SHA-1),
// as used by Google Authenticator, Microsoft Authenticator, Authy and others.
//
// The shared secret is stored encrypted (AES-256-GCM). The key is
// TOTP_ENC_KEY from .env, or else one derived from JWT_SECRET. Changing that
// key makes stored secrets unreadable: users then sign in with a recovery
// code and set two-step sign-in up again.
const crypto = require("crypto");

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32Encode(buf) {
  let bits = 0, value = 0, out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  const clean = String(str).toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0, value = 0;
  const out = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function newSecret() {
  return base32Encode(crypto.randomBytes(20));
}

function codeAt(secret, counter) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac("sha1", base32Decode(secret)).update(buf).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1e6).padStart(6, "0");
}

/**
 * The time step a code belongs to, or null. Allows one step either side for
 * clock drift. Callers refuse a step already used (no replay).
 */
function matchStep(secret, code, now = Date.now()) {
  const c = String(code || "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(c)) return null;
  const step = Math.floor(now / 30000);
  for (const s of [step, step - 1, step + 1]) {
    const expect = codeAt(secret, s);
    if (crypto.timingSafeEqual(Buffer.from(expect), Buffer.from(c))) return s;
  }
  return null;
}

function otpauthUrl(secret, accountName) {
  const label = encodeURIComponent(`PostNew:${accountName}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=PostNew&algorithm=SHA1&digits=6&period=30`;
}

function key() {
  const raw = process.env.TOTP_ENC_KEY || `${process.env.JWT_SECRET}:two-step`;
  return crypto.createHash("sha256").update(raw).digest();
}

function encrypt(secret) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([c.update(secret, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), data].map((b) => b.toString("base64")).join(".");
}

/** The secret, or null when it can't be read (key changed). */
function decrypt(stored) {
  try {
    const [iv, tag, data] = String(stored).split(".").map((s) => Buffer.from(s, "base64"));
    const d = crypto.createDecipheriv("aes-256-gcm", key(), iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(data), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/** Ten one-time recovery codes like "k7d2-9xqm". */
function newRecoveryCodes() {
  const abc = "abcdefghjkmnpqrstuvwxyz23456789";
  return Array.from({ length: 10 }, () => {
    const b = crypto.randomBytes(8);
    const s = Array.from(b, (x) => abc[x % abc.length]).join("");
    return `${s.slice(0, 4)}-${s.slice(4)}`;
  });
}

const hashRecovery = (code) =>
  crypto.createHash("sha256").update(String(code).trim().toLowerCase().replace(/\s/g, "")).digest("hex");

module.exports = {
  base32Encode,
  base32Decode,
  codeAt,
  decrypt,
  encrypt,
  hashRecovery,
  matchStep,
  newRecoveryCodes,
  newSecret,
  otpauthUrl,
};
