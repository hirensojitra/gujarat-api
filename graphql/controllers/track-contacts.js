// Poster-form contacts: one row per person (by mobile number), linked to the
// form submissions in ValueSet. Tables are created on first use and older
// submissions are linked to their contact once per process.
const pool = require("../../database");

const STATUSES = ["new", "contacted", "interested", "supporter", "not_interested"];

const TABLES_SQL = `
CREATE TABLE IF NOT EXISTS KeySet (
  id SERIAL PRIMARY KEY,
  img_id VARCHAR(255) NOT NULL,
  keys_array JSONB NOT NULL
);
CREATE TABLE IF NOT EXISTS ValueSet (
  id SERIAL PRIMARY KEY,
  key_set_id INTEGER REFERENCES KeySet(id),
  value_data JSONB NOT NULL,
  timestamp TIMESTAMPTZ DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS track_contacts (
  id SERIAL PRIMARY KEY,
  mobile VARCHAR(20) NOT NULL UNIQUE,
  name TEXT,
  village TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'new',
  tags TEXT[] NOT NULL DEFAULT '{}',
  assigned_to TEXT,
  consent_at TIMESTAMPTZ,
  opted_out BOOLEAN NOT NULL DEFAULT false,
  first_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS track_contact_notes (
  id SERIAL PRIMARY KEY,
  contact_id INTEGER NOT NULL REFERENCES track_contacts(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE ValueSet ADD COLUMN IF NOT EXISTS contact_id INTEGER REFERENCES track_contacts(id) ON DELETE SET NULL;
ALTER TABLE ValueSet ADD COLUMN IF NOT EXISTS consent BOOLEAN;
CREATE INDEX IF NOT EXISTS keyset_img_id_idx ON KeySet (img_id);
CREATE INDEX IF NOT EXISTS valueset_key_set_id_idx ON ValueSet (key_set_id);
CREATE INDEX IF NOT EXISTS valueset_contact_id_idx ON ValueSet (contact_id);
CREATE INDEX IF NOT EXISTS valueset_timestamp_idx ON ValueSet (timestamp DESC);
CREATE INDEX IF NOT EXISTS track_contacts_last_seen_idx ON track_contacts (last_seen DESC);
CREATE INDEX IF NOT EXISTS track_contacts_status_idx ON track_contacts (status);
CREATE INDEX IF NOT EXISTS track_contacts_tags_idx ON track_contacts USING GIN (tags);
ALTER TABLE track_contacts ADD COLUMN IF NOT EXISTS follow_up_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS track_contacts_follow_up_idx ON track_contacts (follow_up_at) WHERE follow_up_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS track_saved_views (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  query TEXT NOT NULL,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE track_contacts ADD COLUMN IF NOT EXISTS opted_out_at TIMESTAMPTZ;
ALTER TABLE track_contacts ADD COLUMN IF NOT EXISTS opt_out_source TEXT;
CREATE TABLE IF NOT EXISTS track_audit_log (
  id SERIAL PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  user_id TEXT,
  action TEXT NOT NULL,
  summary TEXT NOT NULL,
  detail JSONB
);
CREATE INDEX IF NOT EXISTS track_audit_log_at_idx ON track_audit_log (at DESC);
CREATE TABLE IF NOT EXISTS track_settings (
  key TEXT PRIMARY KEY,
  value JSONB,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS track_contact_notes_contact_idx ON track_contact_notes (contact_id, created_at DESC);
`;

/**
 * A mobile number in one form, so the same person always matches:
 * Indian numbers become +91 and 10 digits; others keep + and their digits.
 * Returns null when it is not a usable number.
 */
function normalizeMobile(value) {
  if (value === null || value === undefined) return null;
  const raw = String(value).trim();
  let digits = raw.replace(/\D/g, "");
  if (digits.startsWith("0091")) digits = digits.slice(4);
  else if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  if (digits.length === 10 && /^[6-9]/.test(digits)) return "+91" + digits;
  if (raw.startsWith("+") && digits.length >= 8 && digits.length <= 15 && !digits.startsWith("91")) return "+" + digits;
  return null;
}

const MOBILE_KEY = /mobile|phone|whatsapp|મોબાઇલ|મોબાઈલ|ફોન|વોટ્સ/i;
const PLACE_WORDS = /village|ગામ|taluka|તાલુકા|district|જિલ્લ|city|શહેર|party|પક્ષ|post|પદ|designation|seat/i;
const NAME_KEY = /name|નામ/i;
const VILLAGE_KEY = /village|ગામ/i;

/** The mobile number in a submission: the poster's "mobile" field first, then a field named like one. */
function pickMobile(values) {
  if (!values || typeof values !== "object") return null;
  if (values.mobile !== undefined) {
    const m = normalizeMobile(values.mobile);
    if (m) return m;
  }
  for (const [k, v] of Object.entries(values)) {
    if (MOBILE_KEY.test(k)) {
      const m = normalizeMobile(v);
      if (m) return m;
    }
  }
  return null;
}

function pickText(values, keyTest, notTest) {
  for (const [k, v] of Object.entries(values || {})) {
    if (keyTest.test(k) && !(notTest && notTest.test(k))) {
      const text = String(v ?? "").trim();
      if (text && text.length <= 200) return text;
    }
  }
  return null;
}

// A field for the visitor's own name ("your name"), preferred when there is one.
const OWN_NAME_KEY = /your|તમારું|તમારુ|આપનું|આપનુ|મારું|મારુ|સંપર્ક|contact/i;
// Names printed on the poster that are not the visitor: the deceased, a candidate, a guest.
const OTHER_PERSON = /સ્વર્ગસ્થ|સ્વ\.|late|deceased|શ્રદ્ધાંજ|candidate|ઉમેદવાર|guest|મહેમાન|child|બાળક|bride|groom|વર|કન્યા/i;

/** Name and village as the visitor typed them, guessed from the form's field titles. */
function pickDetails(values) {
  const notName = new RegExp(PLACE_WORDS.source + '|' + OTHER_PERSON.source, 'i');
  const own = Object.fromEntries(Object.entries(values || {}).filter(([k]) => OWN_NAME_KEY.test(k)));
  return {
    name: pickText(own, NAME_KEY, PLACE_WORDS) || pickText(values, NAME_KEY, notName),
    village: pickText(values, VILLAGE_KEY),
  };
}

/**
 * Adds or updates the contact for a submission and returns its id.
 * Name and village are filled in only when empty, so edits made in the CRM are kept.
 * Giving consent again clears an earlier opt-out.
 */
async function upsertContact(db, { mobile, name, village, consent, at }) {
  const { rows } = await db.query(
    `INSERT INTO track_contacts (mobile, name, village, consent_at, first_seen, last_seen)
     VALUES ($1, $2, $3, CASE WHEN $4 THEN $5::timestamptz END, $5, $5)
     ON CONFLICT (mobile) DO UPDATE SET
       name = COALESCE(NULLIF(track_contacts.name, ''), EXCLUDED.name),
       village = COALESCE(NULLIF(track_contacts.village, ''), EXCLUDED.village),
       consent_at = CASE WHEN $4 THEN $5::timestamptz ELSE track_contacts.consent_at END,
       opted_out = CASE WHEN $4 THEN false ELSE track_contacts.opted_out END,
       opted_out_at = CASE WHEN $4 THEN NULL ELSE track_contacts.opted_out_at END,
       opt_out_source = CASE WHEN $4 THEN NULL ELSE track_contacts.opt_out_source END,
       first_seen = LEAST(track_contacts.first_seen, EXCLUDED.first_seen),
       last_seen = GREATEST(track_contacts.last_seen, EXCLUDED.last_seen),
       updated_at = NOW()
     RETURNING id`,
    [mobile, name, village, !!consent, at || new Date().toISOString()]
  );
  return rows[0].id;
}

/** Links older submissions (saved before contacts existed) to their contact. */
async function linkOldSubmissions() {
  let lastId = 0;
  let linked = 0;
  for (;;) {
    const { rows } = await pool.query(
      `SELECT id, value_data, timestamp FROM ValueSet
        WHERE contact_id IS NULL AND id > $1 ORDER BY id LIMIT 500`,
      [lastId]
    );
    if (!rows.length) break;
    for (const row of rows) {
      lastId = row.id;
      let values = row.value_data;
      if (typeof values === "string") {
        try { values = JSON.parse(values); } catch { continue; }
      }
      const mobile = pickMobile(values);
      if (!mobile) continue;
      const { name, village } = pickDetails(values);
      const at = row.timestamp ? new Date(row.timestamp).toISOString() : null;
      // Consent was not asked for before; it stays unknown for these.
      const contactId = await upsertContact(pool, { mobile, name, village, consent: false, at });
      await pool.query("UPDATE ValueSet SET contact_id = $1 WHERE id = $2 AND contact_id IS NULL", [contactId, row.id]);
      linked++;
    }
  }
  if (linked) console.log(`Tracking: linked ${linked} older submission(s) to contacts`);
}

/**
 * Records who did what to tracking data (exports, deletions, opt-outs, settings).
 * Never throws: a failed log line must not undo the action itself.
 */
async function audit(db, userId, action, summary, detail) {
  try {
    await db.query(
      'INSERT INTO track_audit_log (user_id, action, summary, detail) VALUES ($1, $2, $3, $4)',
      [userId ? String(userId) : null, action, String(summary).slice(0, 500), detail ? JSON.stringify(detail) : null]
    );
  } catch (err) {
    console.error('Tracking audit log failed:', err.message);
  }
}

async function getSetting(key) {
  const { rows } = await pool.query('SELECT value FROM track_settings WHERE key = $1', [key]);
  return rows.length ? rows[0].value : null;
}

const RETENTION_MIN = 3;
const RETENTION_MAX = 60;

/** The cut-off time for a retention period in months (forms older than this go). */
function retentionCutoff(months) {
  const d = new Date();
  d.setMonth(d.getMonth() - months);
  return d.toISOString();
}

/** What a retention run would remove, without removing anything. */
async function retentionPreview(months, db = pool) {
  const cutoff = retentionCutoff(months);
  const { rows } = await db.query(
    `SELECT
       (SELECT COUNT(*) FROM ValueSet WHERE timestamp < $1) AS forms,
       (SELECT COUNT(*) FROM track_contacts c
         WHERE c.last_seen < $1
           AND NOT EXISTS (SELECT 1 FROM ValueSet vs WHERE vs.contact_id = c.id AND vs.timestamp >= $1)) AS people`,
    [cutoff]
  );
  return { cutoff, forms: parseInt(rows[0].forms, 10), people: parseInt(rows[0].people, 10) };
}

/**
 * Removes forms older than the retention period, and people with nothing newer
 * (their notes go with them). Returns what was removed.
 */
async function runRetention(months, userId = null) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const cutoff = retentionCutoff(months);
    const forms = await client.query('DELETE FROM ValueSet WHERE timestamp < $1', [cutoff]);
    const people = await client.query(
      `DELETE FROM track_contacts c
        WHERE c.last_seen < $1
          AND NOT EXISTS (SELECT 1 FROM ValueSet vs WHERE vs.contact_id = c.id)`,
      [cutoff]
    );
    await client.query('COMMIT');
    const result = { cutoff, forms: forms.rowCount, people: people.rowCount };
    if (result.forms || result.people) {
      await audit(pool, userId, 'retention', `Removed ${result.forms} form(s) and ${result.people} person(s) older than ${months} months`, { months, ...result });
    }
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Once a day: apply the retention period, if the owner set one. */
let retentionTimer = null;
function startRetentionTimer() {
  if (retentionTimer || process.env.NODE_ENV === 'test') return;
  const tick = async () => {
    try {
      const months = await getSetting('retention_months');
      if (Number.isInteger(months) && months >= RETENTION_MIN) await runRetention(months);
    } catch (err) {
      console.error('Tracking retention failed:', err.message);
    }
  };
  retentionTimer = setInterval(tick, 24 * 3600 * 1000);
  retentionTimer.unref?.();
  // Also shortly after the API starts, so a restart never skips a day for long.
  setTimeout(tick, 60 * 1000).unref?.();
}

let ready = null;
/** Creates the tables once per process, then links older submissions. */
function ensureContacts() {
  if (!ready) {
    ready = pool
      .query(TABLES_SQL)
      .then(() => linkOldSubmissions())
      .then(() => startRetentionTimer())
      .catch((err) => {
        console.error("Tracking contacts are not available:", err.message);
        ready = null; // try again on a later request
        throw new Error("Tracking is not available right now. Try again shortly.");
      });
  }
  return ready;
}

module.exports = {
  STATUSES,
  TABLES_SQL,
  normalizeMobile,
  pickMobile,
  pickDetails,
  upsertContact,
  ensureContacts,
  audit,
  getSetting,
  retentionPreview,
  runRetention,
  RETENTION_MIN,
  RETENTION_MAX,
  _reset: () => { ready = null; },
};
