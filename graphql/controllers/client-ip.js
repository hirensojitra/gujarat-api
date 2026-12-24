// The visitor's network address, for per-visitor limits.
//
// The API runs behind a web server on the same machine. Express is set to
// trust that web server (index.js: "trust proxy"), so req.ip is the address
// the web server reports in X-Forwarded-For. A visitor can't fake it: Express
// reads the address the web server itself added, not ones sent by the browser.
//
// When the web server does not pass the address on, every request seems to
// come from the server itself (127.0.0.1 or a private address). Then there is
// no way to tell visitors apart, and clientIp() returns null so per-visitor
// limits are skipped rather than lumping everyone together.
const net = require("net");

// The server's own public address: its website (server-side rendering) calls
// the API through the public URL, so its requests must not count as a visitor.
const EXEMPT = new Set(
  String(process.env.RATE_LIMIT_EXEMPT_IPS || "194.163.138.203")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
);

function normalise(ip) {
  const s = String(ip || "").trim();
  return s.startsWith("::ffff:") ? s.slice(7) : s;
}

/** True for loopback and private-network addresses (not a real visitor). */
function isPrivate(ip) {
  if (!net.isIP(ip)) return true;
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 10 || a === 127 || a === 0 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  const l = ip.toLowerCase();
  return l === "::1" || l === "::" || l.startsWith("fc") || l.startsWith("fd") || l.startsWith("fe80");
}

let warned = false;

/** The visitor's address, or null when it can't be told (then skip per-visitor limits). */
function clientIp(req) {
  const ip = normalise(req && req.ip);
  if (EXEMPT.has(ip)) return null;
  if (isPrivate(ip)) {
    if (!warned && req && req.headers && !req.headers["x-forwarded-for"]) {
      warned = true;
      console.warn(
        "Per-visitor limits are off: requests arrive without X-Forwarded-For. " +
          "Set proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for; in the web server."
      );
    }
    return null;
  }
  return ip;
}

/** What the server sees for this request, for the /api/v1/client-check page. */
function describe(req) {
  const ip = normalise(req && req.ip);
  const seen = clientIp(req);
  return {
    your_address: ip,
    per_visitor_limits: seen ? "on" : "off",
    forwarded_header: !!(req.headers && req.headers["x-forwarded-for"]),
    behind_cloudflare: !!(req.headers && req.headers["cf-connecting-ip"]),
  };
}

module.exports = { clientIp, describe, isPrivate };
