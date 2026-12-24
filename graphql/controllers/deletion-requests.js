// "Delete my data" requests from the public page, for an admin to check and carry out.
// A request keeps the number and email only until it is decided.
const pool = require("../../database");

const PROMISED_DAYS = 30; // what the data deletion page promises
const MAX_LISTED = 200;

const TABLE_SQL = `
CREATE TABLE IF NOT EXISTS data_deletion_requests (
  id SERIAL PRIMARY KEY,
  mobile VARCHAR(20),
  email TEXT,
  status VARCHAR(10) NOT NULL DEFAULT 'open',
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at TIMESTAMPTZ,
  decided_by TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS data_deletion_requests_open_idx
  ON data_deletion_requests (COALESCE(mobile, ''), COALESCE(email, '')) WHERE status = 'open';
`;

let ready = null;
function ensureTable() {
  ready = ready || pool.query(TABLE_SQL).catch((err) => {
    ready = null; // try again on a later request
    console.error("Deletion requests are not available:", err.message);
    throw new Error("This is not available right now. Try again shortly.");
  });
  return ready;
}

/** A clean, lowercase email address, or null. */
function normalizeEmail(value) {
  const email = String(value || "").trim().toLowerCase();
  return email.length <= 254 && /^[^\s@<>"',;:]+@[^\s@<>"',;:]+\.[^\s@<>"',;:]+$/.test(email) ? email : null;
}

/** Saves a request; asking again while one is open changes nothing. */
async function add(mobile, email) {
  await ensureTable();
  await pool.query(
    `INSERT INTO data_deletion_requests (mobile, email) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
    [mobile, email]
  );
}

/** Open requests, oldest first, with the days left of the promised 30 (negative when late). */
async function listOpen() {
  await ensureTable();
  const { rows } = await pool.query(
    `SELECT id, mobile, email, requested_at,
            ${PROMISED_DAYS} - FLOOR(EXTRACT(EPOCH FROM NOW() - requested_at) / 86400)::int AS days_left
       FROM data_deletion_requests WHERE status = 'open'
      ORDER BY requested_at, id LIMIT ${MAX_LISTED}`
  );
  return rows;
}

async function countOpen() {
  await ensureTable();
  const { rows } = await pool.query("SELECT COUNT(*)::int AS n FROM data_deletion_requests WHERE status = 'open'");
  return rows[0].n;
}

/** Locks an open request for the caller's transaction, so two admins can't both decide it. */
async function lockOpen(client, id) {
  const { rows } = await client.query(
    "SELECT id, mobile, email FROM data_deletion_requests WHERE id = $1 AND status = 'open' FOR UPDATE",
    [id]
  );
  if (!rows.length) throw new Error("This request was already handled");
  return rows[0];
}

/** Closes the request and forgets the number and email in it. */
async function close(client, id, status, userId) {
  await client.query(
    `UPDATE data_deletion_requests
        SET status = $2, decided_at = NOW(), decided_by = $3, mobile = NULL, email = NULL
      WHERE id = $1`,
    [id, status, String(userId)]
  );
}

module.exports = { ensureTable, normalizeEmail, add, listOpen, countOpen, lockOpen, close };
