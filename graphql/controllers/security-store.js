// Two-step sign-in settings and the sign-in log, in their own tables.
// The tables are made on first use (database/security_tables.sql has the
// same SQL). If they can't be made, sign-in still works: the log is skipped
// and two-step sign-in reports itself unavailable.
const pool = require("../../database");
const { clientIp } = require("./client-ip");

const TABLES_SQL = `
CREATE TABLE IF NOT EXISTS user_two_factor (
  user_id        TEXT PRIMARY KEY,
  secret_enc     TEXT NOT NULL,
  enabled        BOOLEAN NOT NULL DEFAULT FALSE,
  recovery_hashes TEXT[] NOT NULL DEFAULT '{}',
  last_step      BIGINT NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  enabled_at     TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS sign_in_log (
  id         BIGSERIAL PRIMARY KEY,
  user_id    TEXT,
  login_id   TEXT,
  at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  method     TEXT NOT NULL,
  outcome    TEXT NOT NULL,
  device     TEXT,
  ip         TEXT
);
CREATE INDEX IF NOT EXISTS sign_in_log_user_at_idx ON sign_in_log (user_id, at DESC);
CREATE INDEX IF NOT EXISTS sign_in_log_at_idx ON sign_in_log (at DESC);
`;

let ready = null;
/** True once the tables exist. */
function ensureTables() {
  if (!ready) {
    ready = pool
      .query(TABLES_SQL)
      .then(() => true)
      .catch((err) => {
        console.warn("Security tables not available:", err.message);
        ready = null; // try again on a later request
        return false;
      });
  }
  return ready;
}

/** "Chrome on Android" from a User-Agent header. */
function describeDevice(req) {
  const ua = String(req?.headers?.["user-agent"] || "");
  if (!ua) return "Unknown device";
  const browser =
    /Edg\//.test(ua) ? "Edge" :
    /OPR\/|Opera/.test(ua) ? "Opera" :
    /SamsungBrowser/.test(ua) ? "Samsung Internet" :
    /Firefox\//.test(ua) ? "Firefox" :
    /Chrome\//.test(ua) ? "Chrome" :
    /Safari\//.test(ua) ? "Safari" : "A browser";
  const os =
    /Android/.test(ua) ? "Android" :
    /iPhone|iPad|iPod/.test(ua) ? "iPhone or iPad" :
    /Windows/.test(ua) ? "Windows" :
    /Mac OS X|Macintosh/.test(ua) ? "Mac" :
    /Linux/.test(ua) ? "Linux" : "another system";
  return `${browser} on ${os}`;
}

/**
 * Record a sign-in attempt. Never throws.
 * method: password | google | reset | two-step | recovery-code
 * outcome: success | wrong-password | locked | two-step-needed | wrong-code
 */
function logSignIn({ userId = null, loginId = null, method, outcome, req }) {
  (async () => {
    if (!(await ensureTables())) return;
    await pool.query(
      `INSERT INTO sign_in_log (user_id, login_id, method, outcome, device, ip) VALUES ($1,$2,$3,$4,$5,$6)`,
      [userId, loginId ? String(loginId).slice(0, 200) : null, method, outcome, describeDevice(req), clientIp(req)]
    );
    // Keep 90 days; tidy up now and then.
    if (Math.random() < 0.01) {
      await pool.query(`DELETE FROM sign_in_log WHERE at < NOW() - INTERVAL '90 days'`);
    }
  })().catch((err) => console.warn("Sign-in not logged:", err.message));
}

async function hasEarlierSignIn(userId, method) {
  if (!(await ensureTables())) return true; // unknown: don't send "first time" alerts
  const { rowCount } = await pool.query(
    `SELECT 1 FROM sign_in_log WHERE user_id = $1 AND method = $2 AND outcome = 'success' LIMIT 1`,
    [userId, method]
  );
  return rowCount > 0;
}

async function listSignIns({ userId = null, limit = 50 } = {}) {
  if (!(await ensureTables())) return [];
  const n = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);
  const { rows } = await pool.query(
    `SELECT l.id, l.user_id, l.login_id, l.at, l.method, l.outcome, l.device, l.ip,
            ue.email
       FROM sign_in_log l
       LEFT JOIN user_emails ue ON ue.user_id = l.user_id AND ue.is_primary = TRUE
      WHERE ($1::text IS NULL OR l.user_id = $1)
      ORDER BY l.at DESC
      LIMIT $2`,
    [userId, n]
  );
  return rows.map((r) => ({ ...r, id: String(r.id), at: new Date(r.at).toISOString() }));
}

async function getTwoFactor(userId) {
  if (!(await ensureTables())) return null;
  const { rows } = await pool.query(`SELECT * FROM user_two_factor WHERE user_id = $1`, [userId]);
  return rows[0] || null;
}

/** True when the account has two-step sign-in turned on. */
async function twoFactorEnabled(userId) {
  try {
    const row = await getTwoFactor(userId);
    return !!row?.enabled;
  } catch {
    return false;
  }
}

module.exports = {
  describeDevice,
  ensureTables,
  getTwoFactor,
  hasEarlierSignIn,
  listSignIns,
  logSignIn,
  twoFactorEnabled,
  TABLES_SQL,
};
