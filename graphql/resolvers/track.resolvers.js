const pool = require('../../database');
const { verifyRequestVerified } = require('../controllers/session-token');
const limiter = require('../controllers/attempt-limiter');
const contacts = require('../controllers/track-contacts');
const deletions = require('../controllers/deletion-requests');
const accounts = require('../controllers/erase-account');

// Limits for what a poster page may save with one form submission.
const MAX_ID_LENGTH = 255;
const MAX_FIELDS = 60;
const MAX_KEY_LENGTH = 200;
const MAX_VALUE_LENGTH = 2000;
const MAX_TOTAL_BYTES = 20000;
// Limits for what an admin may write on a contact.
const MAX_NOTE_LENGTH = 2000;
const MAX_TAGS = 20;
const MAX_TAG_LENGTH = 40;
const MAX_TEXT_LENGTH = 200;
const OPT_OUT_REPLY =
  'Done. If this number is in our list, we will not contact it about posters again. / થઈ ગયું. જો આ નંબર અમારી યાદીમાં હશે, તો પોસ્ટર અંગે ફરી સંપર્ક નહીં કરીએ.';

const DELETION_REPLY = 'We have your request. / તમારી વિનંતી મળી ગઈ છે.';

/** Only a signed-in Administrator or Owner may read or change tracking data. Returns their user id. */
async function ensureAdmin(req) {
  const payload = await verifyRequestVerified(req);
  const { rows } = await pool.query(
    `SELECT r.code
       FROM users_info ui
       JOIN roles r ON ui.role_id = r.id
      WHERE ui.id = $1`,
    [payload.user_id]
  );
  if (!rows.length || (rows[0].code !== 'ADMINISTRATOR' && rows[0].code !== 'OWNER')) {
    throw new Error('Not authorized: Administrator or Owner role required');
  }
  await require('../controllers/two-step').assertAdminTwoStep(payload.user_id);
  req.trackRole = rows[0].code;
  return payload.user_id;
}

/** Removing data in bulk (retention, cleanup) is for the Owner only. */
async function ownerReady(req) {
  const userId = await adminReady(req);
  if (req.trackRole !== 'OWNER') throw new Error('Only the Owner can change this');
  return userId;
}

/** ensureAdmin, then make sure the tables exist. */
async function adminReady(req) {
  const userId = await ensureAdmin(req);
  await contacts.ensureContacts();
  return userId;
}

function toIso(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

/** Returns a clean copy of the submitted form, or throws when it is not acceptable. */
function cleanFormData(formData) {
  if (!formData || typeof formData !== 'object' || Array.isArray(formData)) {
    throw new Error('formData must be an object');
  }
  const keys = Object.keys(formData);
  if (keys.length === 0) throw new Error('formData is empty');
  if (keys.length > MAX_FIELDS) throw new Error('formData has too many fields');

  const clean = {};
  for (const key of keys) {
    if (key.length > MAX_KEY_LENGTH) throw new Error('formData field name is too long');
    let value = formData[key];
    if (value === null || value === undefined) {
      value = '';
    } else if (typeof value === 'object') {
      value = JSON.stringify(value);
    } else {
      value = String(value);
    }
    if (value.length > MAX_VALUE_LENGTH) throw new Error('formData value is too long');
    clean[key] = value;
  }
  if (Buffer.byteLength(JSON.stringify(clean), 'utf8') > MAX_TOTAL_BYTES) {
    throw new Error('formData is too large');
  }
  return clean;
}

/** A whole-number id from GraphQL, or an error. */
function intId(value, what = 'id') {
  const s = String(value ?? '');
  if (!/^\d{1,10}$/.test(s)) throw new Error(`Invalid ${what}`);
  return Number(s);
}

function pageArgs(page, limit, max = 100, fallback = 25) {
  const p = Math.max(1, parseInt(page, 10) || 1);
  const l = Math.min(max, Math.max(1, parseInt(limit, 10) || fallback));
  return { page: p, limit: l, offset: (p - 1) * l };
}

/** "%text%" for ILIKE, with % and _ in the text matched literally. */
function likeOf(text) {
  return '%' + String(text).replace(/[\\%_]/g, (c) => '\\' + c) + '%';
}

/**
 * A date filter as a timestamp. A plain day ("2026-12-24") used as "to"
 * covers that whole day.
 */
function dateArg(value, endOfDay) {
  if (value === null || value === undefined || value === '') return null;
  const s = String(value);
  const d = new Date(s);
  if (isNaN(d.getTime())) throw new Error('Invalid date');
  if (endOfDay && /^\d{4}-\d{2}-\d{2}$/.test(s)) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString();
}

function cleanText(value, what) {
  if (value === null || value === undefined) return undefined;
  const text = String(value).trim();
  if (text.length > MAX_TEXT_LENGTH) throw new Error(`${what} is too long`);
  return text || null;
}

function cleanTags(tags) {
  if (tags === null || tags === undefined) return undefined;
  if (!Array.isArray(tags)) throw new Error('Tags must be a list');
  const out = [];
  const seen = new Set();
  for (const t of tags) {
    const tag = String(t ?? '').trim().replace(/\s+/g, ' ');
    if (!tag) continue;
    if (tag.length > MAX_TAG_LENGTH) throw new Error(`A tag can be at most ${MAX_TAG_LENGTH} characters`);
    const key = tag.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(tag);
    }
  }
  if (out.length > MAX_TAGS) throw new Error(`A contact can have at most ${MAX_TAGS} tags`);
  return out;
}

const CONTACT_SELECT = `
  SELECT c.id, c.mobile, c.name, c.village, c.status, c.tags, c.assigned_to,
         c.consent_at, c.follow_up_at, c.opted_out, c.opted_out_at, c.opt_out_source, c.first_seen, c.last_seen, c.created_at, c.updated_at,
         COALESCE(s.submissions, 0) AS submissions, COALESCE(s.posters, 0) AS posters,
         NULLIF(TRIM(COALESCE(ui.firstname, '') || ' ' || COALESCE(ui.lastname, '')), '') AS assigned_name
    FROM track_contacts c
    LEFT JOIN LATERAL (
      SELECT COUNT(*) AS submissions, COUNT(DISTINCT ks.img_id) AS posters
        FROM ValueSet vs JOIN KeySet ks ON ks.id = vs.key_set_id
       WHERE vs.contact_id = c.id
    ) s ON true
    LEFT JOIN users_info ui ON ui.id::text = c.assigned_to`;

function contactOut(row) {
  return {
    ...row,
    tags: row.tags || [],
    submissions: parseInt(row.submissions, 10) || 0,
    posters: parseInt(row.posters, 10) || 0,
    consent_at: toIso(row.consent_at),
    follow_up_at: toIso(row.follow_up_at),
    opted_out_at: toIso(row.opted_out_at),
    first_seen: toIso(row.first_seen),
    last_seen: toIso(row.last_seen),
    created_at: toIso(row.created_at),
    updated_at: toIso(row.updated_at),
  };
}

async function contactById(id, db = pool) {
  const { rows } = await db.query(`${CONTACT_SELECT} WHERE c.id = $1`, [id]);
  if (!rows.length) throw new Error('Contact not found');
  return contactOut(rows[0]);
}

const CONTACT_SORT = {
  last_seen: 'c.last_seen',
  first_seen: 'c.first_seen',
  name: 'LOWER(c.name)',
  village: 'LOWER(c.village)',
  status: 'c.status',
  submissions: 'submissions',
  follow_up_at: 'c.follow_up_at',
};

/** WHERE clause and values for the contact list filters. */
function contactWhere(filter = {}) {
  const clauses = [];
  const params = [];
  const add = (sql, value) => {
    params.push(value);
    clauses.push(sql.replace(/\?/g, `$${params.length}`));
  };
  const search = String(filter.search ?? '').trim();
  if (search) {
    if (search.length > 100) throw new Error('Search is too long');
    const digits = search.replace(/\D/g, '');
    if (digits.length >= 3 && digits.length === search.replace(/[\s+()-]/g, '').length) {
      add('c.mobile LIKE ?', likeOf(digits.length > 10 ? digits.slice(-10) : digits));
    } else {
      add("(c.name ILIKE ? ESCAPE '\\' OR c.village ILIKE ? ESCAPE '\\' OR c.mobile ILIKE ? ESCAPE '\\')", likeOf(search));
    }
  }
  if (filter.status) {
    if (!contacts.STATUSES.includes(filter.status)) throw new Error('Unknown status');
    add('c.status = ?', filter.status);
  }
  if (filter.tag) add('? = ANY(c.tags)', String(filter.tag));
  if (filter.village) add('LOWER(c.village) = LOWER(?)', String(filter.village).trim());
  if (filter.assignedTo === 'none') clauses.push('c.assigned_to IS NULL');
  else if (filter.assignedTo) add('c.assigned_to = ?', String(filter.assignedTo));
  if (filter.optedOut === true || filter.optedOut === false) add('c.opted_out = ?', filter.optedOut);
  if (filter.followUp) {
    // "Today" is the day in India, not the server's clock.
    const tomorrow = "((date_trunc('day', NOW() AT TIME ZONE 'Asia/Kolkata') + INTERVAL '1 day') AT TIME ZONE 'Asia/Kolkata')";
    const followUp = {
      due: `c.follow_up_at IS NOT NULL AND c.follow_up_at < ${tomorrow}`,
      upcoming: `c.follow_up_at >= ${tomorrow}`,
      set: 'c.follow_up_at IS NOT NULL',
      none: 'c.follow_up_at IS NULL',
    }[filter.followUp];
    if (!followUp) throw new Error('Unknown follow-up filter');
    clauses.push(followUp);
  }

  // Poster and dates together: "made this poster in this period".
  const from = dateArg(filter.from, false);
  const to = dateArg(filter.to, true);
  if (filter.posterId || from || to) {
    const parts = ['vs.contact_id = c.id'];
    if (filter.posterId) {
      params.push(String(filter.posterId));
      parts.push(`ks.img_id = $${params.length}`);
    }
    if (from) {
      params.push(from);
      parts.push(`vs.timestamp >= $${params.length}`);
    }
    if (to) {
      params.push(to);
      parts.push(`vs.timestamp < $${params.length}`);
    }
    clauses.push(`EXISTS (SELECT 1 FROM ValueSet vs JOIN KeySet ks ON ks.id = vs.key_set_id WHERE ${parts.join(' AND ')})`);
  }
  return { where: clauses.length ? clauses.join(' AND ') : 'true', params };
}

/** Removes contacts left with no submissions and nothing added in the CRM. */
async function dropEmptyContacts(db, contactIds) {
  await db.query(
    `DELETE FROM track_contacts c
      WHERE ($1::int[] IS NULL OR c.id = ANY($1::int[]))
        AND NOT EXISTS (SELECT 1 FROM ValueSet vs WHERE vs.contact_id = c.id)
        AND NOT EXISTS (SELECT 1 FROM track_contact_notes n WHERE n.contact_id = c.id)
        AND c.status = 'new' AND c.tags = '{}' AND c.assigned_to IS NULL`,
    [contactIds || null]
  );
}

function submissionOut(row) {
  let values = row.value_data;
  if (typeof values === 'string') {
    try { values = JSON.parse(values); } catch { values = {}; }
  }
  return {
    id: row.id,
    img_id: row.img_id,
    title: row.title || null,
    contact_id: row.contact_id || null,
    timestamp: toIso(row.timestamp),
    values: values || {},
  };
}

async function inTransaction(work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/** Removes a person and every form they filled in. Returns the number of forms, or null when there is no such person. */
async function eraseContact(client, contactId) {
  const forms = await client.query('DELETE FROM ValueSet WHERE contact_id = $1', [contactId]);
  const { rowCount } = await client.query('DELETE FROM track_contacts WHERE id = $1', [contactId]);
  return rowCount ? forms.rowCount : null;
}

const EXPORT_LIMIT = 10000;
const MAX_INSIGHT_DAYS = 366;
const IST = "'Asia/Kolkata'";

/** A day "yyyy-mm-dd" from the client, or the fallback. */
function dayArg(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  const s = String(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(new Date(s + 'T00:00:00Z').getTime())) throw new Error('Invalid date');
  return s;
}

/** Today in India as yyyy-mm-dd. */
function todayIst() {
  return new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
}

function addDays(day, n) {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Saved-view query strings: Contacts filters only, nothing else. */
const VIEW_KEYS = new Set(['q', 'status', 'tag', 'poster', 'village', 'from', 'to', 'assigned', 'follow', 'contact', 'size', 'sort', 'dir']);
function cleanViewQuery(query) {
  const text = String(query ?? '').replace(/^\?/, '');
  if (text.length > 1000) throw new Error('This view has too many filters');
  const params = new URLSearchParams(text);
  const kept = new URLSearchParams();
  for (const [k, v] of params) {
    if (VIEW_KEYS.has(k) && v !== '' && v.length <= 200) kept.set(k, v);
  }
  const out = kept.toString();
  if (!out) throw new Error('Choose some filters before saving a view');
  return out;
}

function retentionMonths(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < contacts.RETENTION_MIN || n > contacts.RETENTION_MAX) {
    throw new Error(`Choose between ${contacts.RETENTION_MIN} and ${contacts.RETENTION_MAX} months`);
  }
  return n;
}

/**
 * Forms kept for posters that no longer collect them: tracking switched off,
 * or the poster deleted (or gone altogether).
 */
const LEFTOVER_FROM = `
  FROM ValueSet vs
  JOIN KeySet ks ON ks.id = vs.key_set_id
  LEFT JOIN post_details pd ON pd.id = ks.img_id`;
const TRACKING_OFF = 'pd.id IS NOT NULL AND pd.deleted = false AND pd.track IS NOT TRUE';
const POSTER_GONE = '(pd.id IS NULL OR pd.deleted = true)';

async function leftoverCounts(db) {
  const { rows } = await db.query(
    `SELECT COUNT(*) FILTER (WHERE ${TRACKING_OFF}) AS tracking_off,
            COUNT(DISTINCT ks.img_id) FILTER (WHERE ${TRACKING_OFF}) AS tracking_off_posters,
            COUNT(*) FILTER (WHERE ${POSTER_GONE}) AS poster_gone,
            COUNT(DISTINCT ks.img_id) FILTER (WHERE ${POSTER_GONE}) AS poster_gone_posters
     ${LEFTOVER_FROM}`
  );
  const r = rows[0];
  return {
    tracking_off: parseInt(r.tracking_off, 10),
    tracking_off_posters: parseInt(r.tracking_off_posters, 10),
    poster_gone: parseInt(r.poster_gone, 10),
    poster_gone_posters: parseInt(r.poster_gone_posters, 10),
  };
}

const resolvers = {
  Query: {
    getTrackData: async (_, { imgParam }, { req }) => {
      await adminReady(req);
      try {
        const result = await pool.query(
          `SELECT vs.id, vs.key_set_id, vs.value_data, vs.timestamp, vs.contact_id, c.opted_out
             FROM KeySet ks
             JOIN ValueSet vs ON ks.id = vs.key_set_id
             LEFT JOIN track_contacts c ON c.id = vs.contact_id
            WHERE ks.img_id = $1
            ORDER BY vs.timestamp DESC`,
          [imgParam]
        );
        return result.rows.map((row) => ({
          id: row.id,
          key_set_id: row.key_set_id,
          value_data: row.value_data,
          timestamp: toIso(row.timestamp),
          contact_id: row.contact_id,
          ...contacts.pickDetails(row.value_data),
          mobile: contacts.pickMobile(row.value_data),
          opted_out: row.opted_out === true,
        }));
      } catch (error) {
        console.error('Error fetching track data:', error);
        throw new Error('Failed to fetch track data');
      }
    },
    getAllTrackedPosters: async (_, __, { req }) => {
      await adminReady(req);
      try {
        // Midnight in India, some days ago.
        const daysAgo = (n) => `(((NOW() AT TIME ZONE ${IST})::date - ${n})::timestamp AT TIME ZONE ${IST})`;
        const result = await pool.query(`
          SELECT ks.img_id, MAX(pd.title) AS title, COUNT(vs.id) AS total_downloads,
                 COUNT(DISTINCT vs.contact_id) AS unique_contacts, MAX(vs.timestamp) AS latest_download,
                 COUNT(vs.id) FILTER (WHERE vs.timestamp >= ${daysAgo(6)}) AS last_7_days,
                 COUNT(vs.id) FILTER (WHERE vs.timestamp >= ${daysAgo(13)} AND vs.timestamp < ${daysAgo(6)}) AS previous_7_days,
                 COUNT(pd.id) > 0 AS found, BOOL_OR(pd.deleted) AS deleted, BOOL_OR(pd.track) AS track
            FROM KeySet ks
            JOIN ValueSet vs ON ks.id = vs.key_set_id
            LEFT JOIN post_details pd ON pd.id = ks.img_id
           GROUP BY ks.img_id
           ORDER BY latest_download DESC
        `);
        return result.rows.map((row) => ({
          img_id: row.img_id,
          title: row.title || null,
          total_downloads: parseInt(row.total_downloads, 10),
          unique_contacts: parseInt(row.unique_contacts, 10) || 0,
          latest_download: toIso(row.latest_download),
          last_7_days: parseInt(row.last_7_days, 10) || 0,
          previous_7_days: parseInt(row.previous_7_days, 10) || 0,
          state: !row.found ? 'gone' : row.deleted ? 'deleted' : row.track ? 'on' : 'off',
        }));
      } catch (error) {
        console.error('Error fetching all tracked posters:', error);
        throw new Error('Failed to fetch all tracked posters');
      }
    },
    trackSubmissions: async (_, { imgParam, search, from, to, page, limit }, { req }) => {
      await adminReady(req);
      if (!imgParam || String(imgParam).length > MAX_ID_LENGTH) throw new Error('imgParam is required');
      const pg = pageArgs(page, limit, 500, 50);
      const params = [String(imgParam)];
      const clauses = ['ks.img_id = $1'];
      const text = String(search ?? '').trim();
      if (text) {
        if (text.length > 100) throw new Error('Search is too long');
        params.push(likeOf(text));
        clauses.push(`vs.value_data::text ILIKE $${params.length} ESCAPE '\\'`);
      }
      const fromAt = dateArg(from, false);
      const toAt = dateArg(to, true);
      if (fromAt) { params.push(fromAt); clauses.push(`vs.timestamp >= $${params.length}`); }
      if (toAt) { params.push(toAt); clauses.push(`vs.timestamp < $${params.length}`); }
      const where = clauses.join(' AND ');
      const { rows } = await pool.query(
        `SELECT vs.id, ks.img_id, pd.title, vs.contact_id, vs.timestamp, vs.value_data
           FROM ValueSet vs
           JOIN KeySet ks ON ks.id = vs.key_set_id
           LEFT JOIN post_details pd ON pd.id = ks.img_id
          WHERE ${where}
          ORDER BY vs.timestamp DESC NULLS LAST, vs.id DESC
          LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, pg.limit, pg.offset]
      );
      const { rows: cnt } = await pool.query(
        `SELECT COUNT(*) AS n FROM ValueSet vs JOIN KeySet ks ON ks.id = vs.key_set_id WHERE ${where}`,
        params
      );
      return { items: rows.map(submissionOut), total: parseInt(cnt[0].n, 10), page: pg.page, limit: pg.limit };
    },
    trackContacts: async (_, { filter, page, limit, sortBy, order }, { req }) => {
      await adminReady(req);
      const pg = pageArgs(page, limit, 200, 25);
      const { where, params } = contactWhere(filter || {});
      const column = CONTACT_SORT[sortBy] || CONTACT_SORT.last_seen;
      const dir = String(order).toLowerCase() === 'asc' ? 'ASC' : 'DESC';
      const { rows } = await pool.query(
        `${CONTACT_SELECT}
          WHERE ${where}
          ORDER BY ${column} ${dir} NULLS LAST, c.id DESC
          LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, pg.limit, pg.offset]
      );
      const { rows: cnt } = await pool.query(`SELECT COUNT(*) AS n FROM track_contacts c WHERE ${where}`, params);
      return { items: rows.map(contactOut), total: parseInt(cnt[0].n, 10), page: pg.page, limit: pg.limit };
    },
    trackContact: async (_, { id }, { req }) => {
      await adminReady(req);
      const contactId = intId(id, 'contact id');
      const contact = await contactById(contactId);
      const { rows: subs } = await pool.query(
        `SELECT vs.id, ks.img_id, pd.title, vs.contact_id, vs.timestamp, vs.value_data
           FROM ValueSet vs
           JOIN KeySet ks ON ks.id = vs.key_set_id
           LEFT JOIN post_details pd ON pd.id = ks.img_id
          WHERE vs.contact_id = $1
          ORDER BY vs.timestamp DESC NULLS LAST, vs.id DESC
          LIMIT 500`,
        [contactId]
      );
      const { rows: notes } = await pool.query(
        `SELECT n.id, n.contact_id, n.body, n.created_by, n.created_at,
                NULLIF(TRIM(COALESCE(ui.firstname, '') || ' ' || COALESCE(ui.lastname, '')), '') AS author_name
           FROM track_contact_notes n
           LEFT JOIN users_info ui ON ui.id::text = n.created_by
          WHERE n.contact_id = $1
          ORDER BY n.created_at DESC, n.id DESC`,
        [contactId]
      );
      return {
        contact,
        submissions: subs.map(submissionOut),
        notes: notes.map((n) => ({ ...n, created_at: toIso(n.created_at) })),
      };
    },
    trackContactTags: async (_, __, { req }) => {
      await adminReady(req);
      const { rows } = await pool.query(
        `SELECT DISTINCT unnest(tags) AS tag FROM track_contacts ORDER BY 1 LIMIT 500`
      );
      return rows.map((r) => r.tag);
    },
    trackFollowUpsDue: async (_, __, { req }) => {
      await adminReady(req);
      const { where, params } = contactWhere({ followUp: 'due', optedOut: false });
      const { rows } = await pool.query(`SELECT COUNT(*) AS n FROM track_contacts c WHERE ${where}`, params);
      return parseInt(rows[0].n, 10);
    },
    trackInsights: async (_, { from, to, posterId }, { req }) => {
      await adminReady(req);
      const toDay = dayArg(to, todayIst());
      const fromDay = dayArg(from, addDays(toDay, -29));
      if (fromDay > toDay) throw new Error('The start date is after the end date');
      const span = Math.round((new Date(toDay) - new Date(fromDay)) / 86400e3) + 1;
      if (span > MAX_INSIGHT_DAYS) throw new Error('Choose a period of a year or less');
      const poster = posterId ? String(posterId) : null;
      // Submissions in the period (India days), optionally for one poster.
      const inPeriod = `
        SELECT vs.id, vs.contact_id, ks.img_id, (vs.timestamp AT TIME ZONE ${IST})::date AS day
          FROM ValueSet vs JOIN KeySet ks ON ks.id = vs.key_set_id
         WHERE vs.timestamp >= ($1::date::timestamp AT TIME ZONE ${IST})
           AND vs.timestamp < (($2::date + 1)::timestamp AT TIME ZONE ${IST})
           AND ($3::text IS NULL OR ks.img_id = $3)`;
      const args = [fromDay, toDay, poster];
      const [days, totals, posters, villages, statuses, due] = await Promise.all([
        pool.query(
          `WITH p AS (${inPeriod}),
                firsts AS (SELECT c.id, (c.first_seen AT TIME ZONE ${IST})::date AS day FROM track_contacts c
                            WHERE c.id IN (SELECT contact_id FROM p WHERE contact_id IS NOT NULL))
           SELECT to_char(d::date, 'YYYY-MM-DD') AS day,
                  (SELECT COUNT(*) FROM p WHERE p.day = d::date) AS submissions,
                  (SELECT COUNT(*) FROM firsts f WHERE f.day = d::date) AS new_people
             FROM generate_series($1::date, $2::date, INTERVAL '1 day') AS d
            ORDER BY d`,
          args
        ),
        pool.query(
          `WITH p AS (${inPeriod}),
                people AS (SELECT DISTINCT contact_id FROM p WHERE contact_id IS NOT NULL)
           SELECT (SELECT COUNT(*) FROM p) AS submissions,
                  (SELECT COUNT(*) FROM people) AS people,
                  (SELECT COUNT(*) FROM people JOIN track_contacts c ON c.id = people.contact_id
                    WHERE c.first_seen < ($1::date::timestamp AT TIME ZONE ${IST})) AS returning_people`,
          args
        ),
        pool.query(
          `WITH p AS (${inPeriod})
           SELECT p.img_id, MAX(pd.title) AS title, COUNT(*) AS submissions, COUNT(DISTINCT p.contact_id) AS people
             FROM p LEFT JOIN post_details pd ON pd.id = p.img_id
            GROUP BY p.img_id ORDER BY submissions DESC, p.img_id LIMIT 10`,
          args
        ),
        pool.query(
          `WITH p AS (${inPeriod})
           SELECT c.village AS label, COUNT(DISTINCT c.id) AS count
             FROM p JOIN track_contacts c ON c.id = p.contact_id
            WHERE COALESCE(c.village, '') <> ''
            GROUP BY c.village ORDER BY count DESC, c.village LIMIT 10`,
          args
        ),
        pool.query(`SELECT status AS label, COUNT(*) AS count FROM track_contacts GROUP BY status`),
        (async () => {
          const { where, params } = contactWhere({ followUp: 'due', optedOut: false });
          return pool.query(`SELECT COUNT(*) AS n FROM track_contacts c WHERE ${where}`, params);
        })(),
      ]);
      const int = (v) => parseInt(v, 10) || 0;
      const t = totals.rows[0];
      const people = int(t.people);
      const returning = int(t.returning_people);
      const statusCounts = Object.fromEntries(statuses.rows.map((r) => [r.label, int(r.count)]));
      return {
        from: fromDay,
        to: toDay,
        submissions: int(t.submissions),
        people,
        new_people: people - returning,
        returning_people: returning,
        days: days.rows.map((r) => ({ day: r.day, submissions: int(r.submissions), new_people: int(r.new_people) })),
        top_posters: posters.rows.map((r) => ({ img_id: r.img_id, title: r.title || null, submissions: int(r.submissions), people: int(r.people) })),
        top_villages: villages.rows.map((r) => ({ label: r.label, count: int(r.count) })),
        // Every status, in the CRM's order, even when nobody has it.
        statuses: contacts.STATUSES.map((code) => ({ label: code, count: statusCounts[code] || 0 })),
        follow_ups_due: int(due.rows[0].n),
      };
    },
    trackContactsExport: async (_, { filter, sortBy, order }, { req }) => {
      const userId = await adminReady(req);
      const { where, params } = contactWhere(filter || {});
      const column = CONTACT_SORT[sortBy] || CONTACT_SORT.last_seen;
      const dir = String(order).toLowerCase() === 'asc' ? 'ASC' : 'DESC';
      const { rows } = await pool.query(
        `${CONTACT_SELECT} WHERE ${where} ORDER BY ${column} ${dir} NULLS LAST, c.id DESC LIMIT ${EXPORT_LIMIT}`,
        params
      );
      await contacts.audit(pool, userId, 'export', `Exported ${rows.length} contact(s)`, { filter: filter || {}, rows: rows.length });
      return rows.map(contactOut);
    },
    trackSavedViews: async (_, __, { req }) => {
      await adminReady(req);
      const { rows } = await pool.query(
        `SELECT v.id, v.name, v.query, v.created_by, v.created_at,
                NULLIF(TRIM(COALESCE(ui.firstname, '') || ' ' || COALESCE(ui.lastname, '')), '') AS author_name
           FROM track_saved_views v LEFT JOIN users_info ui ON ui.id::text = v.created_by
          ORDER BY LOWER(v.name), v.id`
      );
      return rows.map((r) => ({ ...r, created_at: toIso(r.created_at) }));
    },
    trackAuditLog: async (_, { page, limit, action }, { req }) => {
      await adminReady(req);
      const { limit: size, offset } = pageArgs(page, limit);
      const params = [];
      let where = 'true';
      if (action) {
        params.push(String(action).slice(0, 40));
        where = `a.action = $${params.length}`;
      }
      const total = await pool.query(`SELECT COUNT(*) FROM track_audit_log a WHERE ${where}`, params);
      const { rows } = await pool.query(
        `SELECT a.id, a.at, a.user_id, a.action, a.summary,
                NULLIF(TRIM(COALESCE(ui.firstname, '') || ' ' || COALESCE(ui.lastname, '')), '') AS user_name
           FROM track_audit_log a LEFT JOIN users_info ui ON ui.id::text = a.user_id
          WHERE ${where} ORDER BY a.at DESC, a.id DESC LIMIT ${size} OFFSET ${offset}`,
        params
      );
      return { total: parseInt(total.rows[0].count, 10), items: rows.map((r) => ({ ...r, at: toIso(r.at) })) };
    },
    trackPrivacy: async (_, __, { req }) => {
      await adminReady(req);
      const months = await contacts.getSetting('retention_months');
      const left = await leftoverCounts(pool);
      const opted = await pool.query(
        `SELECT COUNT(*) FILTER (WHERE opted_out) AS opted_out,
                COUNT(*) FILTER (WHERE opted_out AND opt_out_source = 'visitor') AS by_visitor,
                COUNT(*) FILTER (WHERE consent_at IS NULL AND NOT opted_out) AS consent_unknown
           FROM track_contacts`
      );
      return {
        retention_months: Number.isInteger(months) ? months : null,
        retention: Number.isInteger(months) ? await contacts.retentionPreview(months) : null,
        leftovers: left,
        opted_out: parseInt(opted.rows[0].opted_out, 10),
        opted_out_by_visitor: parseInt(opted.rows[0].by_visitor, 10),
        consent_unknown: parseInt(opted.rows[0].consent_unknown, 10),
        can_manage: req.trackRole === 'OWNER',
      };
    },
    dataDeletionOpenCount: async (_, __, { req }) => {
      await adminReady(req);
      return deletions.countOpen();
    },
    dataDeletionRequests: async (_, __, { req }) => {
      await adminReady(req);
      const open = await deletions.listOpen();
      const found = await pool.query(
        `SELECT c.id, c.mobile, c.name, c.village,
                (SELECT COUNT(*)::int FROM ValueSet vs WHERE vs.contact_id = c.id) AS forms
           FROM track_contacts c WHERE c.mobile = ANY($1::text[])`,
        [open.map((r) => r.mobile).filter(Boolean)]
      );
      const list = [];
      for (const r of open) {
        const account = await accounts.findAccount(r.email);
        list.push({
          ...r,
          requested_at: toIso(r.requested_at),
          contact: found.rows.find((c) => c.mobile === r.mobile) || null,
          account: account && { ...account, blocked: accounts.blockedReason(account) },
        });
      }
      return list;
    },
    trackRetentionPreview: async (_, { months }, { req }) => {
      await adminReady(req);
      return contacts.retentionPreview(retentionMonths(months));
    },
    trackAssignees: async (_, __, { req }) => {
      await adminReady(req);
      const { rows } = await pool.query(
        `SELECT ui.id::text AS id,
                COALESCE(NULLIF(TRIM(COALESCE(ui.firstname, '') || ' ' || COALESCE(ui.lastname, '')), ''), uu.username, 'User ' || ui.id::text) AS name
           FROM users_info ui
           JOIN roles r ON r.id = ui.role_id
           LEFT JOIN user_usernames uu ON uu.user_id = ui.id AND uu.status = 'active'
          WHERE r.code IN ('OWNER', 'ADMINISTRATOR')
          ORDER BY 2`
      );
      return rows;
    },
  },
  Mutation: {
    // Public on purpose: the poster page saves the form when someone generates a poster.
    saveTrackData: async (_, { input }, { req } = {}) => {
      const { formData, imgParam, consent } = input || {};
      if (!imgParam || typeof imgParam !== 'string' || imgParam.length > MAX_ID_LENGTH) {
        throw new Error('imgParam is required');
      }
      const clean = cleanFormData(formData);
      delete clean.consent;
      if (!Object.keys(clean).length) throw new Error('formData is empty');
      limiter.trackFromIp(req);
      await contacts.ensureContacts();

      const client = await pool.connect();
      try {
        const poster = await client.query(
          'SELECT track FROM post_details WHERE id = $1 AND deleted = false',
          [imgParam]
        );
        if (!poster.rows.length) throw new Error('Poster not found');
        // Only posters with tracking switched on keep what visitors typed.
        if (poster.rows[0].track !== true) return { message: 'Tracking is off for this poster' };
        // And only when the visitor agreed to it on the form.
        if (consent !== true) return { message: 'Not saved: the visitor did not agree' };

        await client.query('BEGIN');
        const keysArray = JSON.stringify(Object.keys(clean));
        let keySetId;
        const keySetResult = await client.query(
          'SELECT id FROM KeySet WHERE img_id = $1 AND keys_array = $2 ORDER BY id LIMIT 1',
          [imgParam, keysArray]
        );
        if (keySetResult.rows.length > 0) {
          keySetId = keySetResult.rows[0].id;
        } else {
          const inserted = await client.query(
            'INSERT INTO KeySet (img_id, keys_array) VALUES ($1, $2) RETURNING id',
            [imgParam, keysArray]
          );
          keySetId = inserted.rows[0].id;
        }

        const mobile = contacts.pickMobile(clean);
        let contactId = null;
        if (mobile) {
          const { name, village } = contacts.pickDetails(clean);
          contactId = await contacts.upsertContact(client, { mobile, name, village, consent: true });
        }
        await client.query(
          'INSERT INTO ValueSet (key_set_id, value_data, contact_id, consent) VALUES ($1, $2, $3, true)',
          [keySetId, JSON.stringify(clean), contactId]
        );
        await client.query('COMMIT');
        return { message: 'Data saved successfully to database' };
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        if (error.message === 'Poster not found') throw error;
        console.error('Error saving track data:', error);
        throw new Error('Failed to save data');
      } finally {
        client.release();
      }
    },
    deleteTrackData: async (_, { imgParam }, { req }) => {
      const userId = await adminReady(req);
      try {
        const deleted = await inTransaction(async (client) => {
          const keySets = await client.query('SELECT id FROM KeySet WHERE img_id = $1', [imgParam]);
          if (!keySets.rows.length) return 0;
          const keySetIds = keySets.rows.map((row) => row.id);
          const res = await client.query(
            'DELETE FROM ValueSet WHERE key_set_id = ANY($1::int[]) RETURNING contact_id',
            [keySetIds]
          );
          await client.query('DELETE FROM KeySet WHERE img_id = $1', [imgParam]);
          const touched = [...new Set(res.rows.map((r) => r.contact_id).filter(Boolean))];
          if (touched.length) await dropEmptyContacts(client, touched);
          return res.rowCount;
        });
        if (deleted) await contacts.audit(pool, userId, 'delete', `Deleted all ${deleted} form(s) of poster ${imgParam}`, { img_id: imgParam, forms: deleted });
        return {
          message: deleted
            ? `Deleted ${deleted} tracking record${deleted === 1 ? '' : 's'}`
            : 'No tracking data found for this poster',
        };
      } catch (error) {
        console.error('Error deleting track data:', error);
        throw new Error('Failed to delete tracking data');
      }
    },
    updateTrackContact: async (_, { id, input }, { req }) => {
      await adminReady(req);
      const contactId = intId(id, 'contact id');
      const changes = input || {};
      const sets = [];
      const vals = [];
      const set = (column, value) => {
        vals.push(value);
        sets.push(`${column} = $${vals.length}`);
      };
      const name = cleanText(changes.name, 'Name');
      if (name !== undefined) set('name', name);
      const village = cleanText(changes.village, 'Village');
      if (village !== undefined) set('village', village);
      if (changes.status !== undefined && changes.status !== null) {
        if (!contacts.STATUSES.includes(changes.status)) throw new Error('Unknown status');
        set('status', changes.status);
      }
      const tags = cleanTags(changes.tags);
      if (tags !== undefined) set('tags', tags);
      if (changes.follow_up_at !== undefined && changes.follow_up_at !== null) {
        set('follow_up_at', changes.follow_up_at === '' ? null : dateArg(changes.follow_up_at, false));
      }
      if (changes.assigned_to !== undefined && changes.assigned_to !== null) {
        const who = String(changes.assigned_to).trim();
        if (who) {
          const { rows } = await pool.query(
            `SELECT 1 FROM users_info ui JOIN roles r ON r.id = ui.role_id
              WHERE ui.id::text = $1 AND r.code IN ('OWNER', 'ADMINISTRATOR')`,
            [who]
          );
          if (!rows.length) throw new Error('A contact can only be assigned to an administrator or owner');
          set('assigned_to', who);
        } else {
          set('assigned_to', null);
        }
      }
      if (!sets.length) throw new Error('Nothing to change');
      vals.push(contactId);
      const { rowCount } = await pool.query(
        `UPDATE track_contacts SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${vals.length}`,
        vals
      );
      if (!rowCount) throw new Error('Contact not found');
      return contactById(contactId);
    },
    bulkUpdateTrackContacts: async (_, { ids, input }, { req }) => {
      const userId = await adminReady(req);
      if (!Array.isArray(ids) || !ids.length) throw new Error('Choose at least one contact');
      if (ids.length > 500) throw new Error('At most 500 contacts can be changed at once');
      const contactIds = [...new Set(ids.map((i) => intId(i, 'contact id')))];
      const changes = input || {};
      const sets = [];
      const vals = [contactIds];
      const set = (sql, value) => {
        vals.push(value);
        sets.push(sql.replace(/\?/g, `$${vals.length}`));
      };
      if (changes.status !== undefined && changes.status !== null) {
        if (!contacts.STATUSES.includes(changes.status)) throw new Error('Unknown status');
        set('status = ?', changes.status);
      }
      const add = cleanTags(changes.addTags) || [];
      const remove = (cleanTags(changes.removeTags) || []).map((t) => t.toLowerCase());
      if (add.length || remove.length) {
        // Remove first (any letter case), then add the new ones that are not there yet.
        vals.push(remove);
        const removeAt = vals.length;
        vals.push(add);
        const addAt = vals.length;
        sets.push(`tags = (
          SELECT COALESCE(array_agg(t ORDER BY o), '{}') FROM (
            SELECT t, o FROM unnest(tags) WITH ORDINALITY AS x(t, o) WHERE LOWER(t) <> ALL($${removeAt}::text[])
            UNION ALL
            SELECT a, 1000 + o FROM unnest($${addAt}::text[]) WITH ORDINALITY AS y(a, o)
             WHERE NOT EXISTS (SELECT 1 FROM unnest(tags) AS z(e) WHERE LOWER(z.e) = LOWER(y.a) AND LOWER(z.e) <> ALL($${removeAt}::text[]))
          ) kept)`);
      }
      if (changes.assigned_to !== undefined && changes.assigned_to !== null) {
        const who = String(changes.assigned_to).trim();
        if (who) {
          const { rows } = await pool.query(
            `SELECT 1 FROM users_info ui JOIN roles r ON r.id = ui.role_id
              WHERE ui.id::text = $1 AND r.code IN ('OWNER', 'ADMINISTRATOR')`,
            [who]
          );
          if (!rows.length) throw new Error('A contact can only be assigned to an administrator or owner');
          set('assigned_to = ?', who);
        } else {
          sets.push('assigned_to = NULL');
        }
      }
      if (!sets.length) throw new Error('Nothing to change');
      const { rowCount } = await pool.query(
        `UPDATE track_contacts SET ${sets.join(', ')}, updated_at = NOW() WHERE id = ANY($1::int[])`,
        vals
      );
      // A tag list can grow past the limit when tags are added to many people at once.
      await pool.query(
        `UPDATE track_contacts SET tags = tags[1:${MAX_TAGS}] WHERE id = ANY($1::int[]) AND cardinality(tags) > ${MAX_TAGS}`,
        [contactIds]
      );
      const what = [changes.status && `status ${changes.status}`, add.length && `added tags ${add.join(', ')}`,
        remove.length && `removed tags ${remove.join(', ')}`, changes.assigned_to != null && 'assignee'].filter(Boolean).join('; ');
      await contacts.audit(pool, userId, 'bulk', `Changed ${rowCount} contact(s): ${what}`, { ids: contactIds.slice(0, 500), rows: rowCount });
      return rowCount;
    },
    saveTrackView: async (_, { name, query }, { req }) => {
      const userId = await adminReady(req);
      const title = String(name ?? '').trim().replace(/\s+/g, ' ');
      if (!title) throw new Error('Give the view a name');
      if (title.length > 60) throw new Error('A view name can be at most 60 characters');
      const clean = cleanViewQuery(query);
      // The same name again replaces that view, so a view can be updated.
      const { rows: same } = await pool.query('SELECT id FROM track_saved_views WHERE LOWER(name) = LOWER($1) LIMIT 1', [title]);
      if (!same.length) {
        const { rows: count } = await pool.query('SELECT COUNT(*) AS n FROM track_saved_views');
        if (parseInt(count[0].n, 10) >= 100) throw new Error('There are 100 saved views already. Delete some first.');
      }
      const { rows } = same.length
        ? await pool.query(
            `UPDATE track_saved_views SET name = $1, query = $2, created_by = $3, created_at = NOW() WHERE id = $4
             RETURNING id, name, query, created_by, created_at`,
            [title, clean, String(userId), same[0].id]
          )
        : await pool.query(
            `INSERT INTO track_saved_views (name, query, created_by) VALUES ($1, $2, $3)
             RETURNING id, name, query, created_by, created_at`,
            [title, clean, String(userId)]
          );
      return { ...rows[0], created_at: toIso(rows[0].created_at), author_name: null };
    },
    deleteTrackView: async (_, { id }, { req }) => {
      await adminReady(req);
      const { rowCount } = await pool.query('DELETE FROM track_saved_views WHERE id = $1', [intId(id, 'view id')]);
      if (!rowCount) throw new Error('Saved view not found');
      return true;
    },
    addTrackContactNote: async (_, { contactId, body }, { req }) => {
      const userId = await adminReady(req);
      const id = intId(contactId, 'contact id');
      const text = String(body ?? '').trim();
      if (!text) throw new Error('Write a note first');
      if (text.length > MAX_NOTE_LENGTH) throw new Error(`A note can be at most ${MAX_NOTE_LENGTH} characters`);
      const { rows: found } = await pool.query('SELECT 1 FROM track_contacts WHERE id = $1', [id]);
      if (!found.length) throw new Error('Contact not found');
      const { rows } = await pool.query(
        `INSERT INTO track_contact_notes (contact_id, body, created_by) VALUES ($1, $2, $3)
         RETURNING id, contact_id, body, created_by, created_at`,
        [id, text, String(userId)]
      );
      await pool.query('UPDATE track_contacts SET updated_at = NOW() WHERE id = $1', [id]);
      const { rows: author } = await pool.query(
        `SELECT NULLIF(TRIM(COALESCE(firstname, '') || ' ' || COALESCE(lastname, '')), '') AS name
           FROM users_info WHERE id::text = $1`,
        [String(userId)]
      );
      return { ...rows[0], created_at: toIso(rows[0].created_at), author_name: author[0]?.name || null };
    },
    deleteTrackContactNote: async (_, { id }, { req }) => {
      await adminReady(req);
      const { rowCount } = await pool.query('DELETE FROM track_contact_notes WHERE id = $1', [intId(id, 'note id')]);
      if (!rowCount) throw new Error('Note not found');
      return true;
    },
    deleteTrackSubmission: async (_, { id }, { req }) => {
      const userId = await adminReady(req);
      const subId = intId(id, 'submission id');
      await inTransaction(async (client) => {
        const { rows } = await client.query('DELETE FROM ValueSet WHERE id = $1 RETURNING contact_id', [subId]);
        if (!rows.length) throw new Error('Submission not found');
        if (rows[0].contact_id) await dropEmptyContacts(client, [rows[0].contact_id]);
      });
      await contacts.audit(pool, userId, 'delete', `Deleted form #${subId}`, { submission_id: subId });
      return true;
    },
    deleteTrackContact: async (_, { id }, { req }) => {
      const userId = await adminReady(req);
      const contactId = intId(id, 'contact id');
      const forms = await inTransaction(async (client) => {
        const removed = await eraseContact(client, contactId);
        if (removed === null) throw new Error('Contact not found');
        return removed;
      });
      // The log keeps the id only: the person asked for their details to go.
      await contacts.audit(pool, userId, 'delete', `Deleted contact #${contactId} and their ${forms} form(s)`, { contact_id: contactId, forms });
      return true;
    },
    /** Public: anyone can ask for a number to stop being contacted. The answer never says whether we know it. */
    requestTrackOptOut: async (_, { mobile }, { req } = {}) => {
      limiter.optOutFromIp(req);
      const typed = String(mobile || '').trim();
      // Digits, spaces, + - ( ) only: anything else is not a phone number.
      const number = typed.length <= 30 && /^[\d\s+()-]+$/.test(typed) ? contacts.normalizeMobile(typed) : null;
      if (!number) throw new Error('Enter a valid mobile number');
      limiter.optOutForNumber(number);
      await contacts.ensureContacts();
      const { rows } = await pool.query(
        `UPDATE track_contacts
            SET opted_out = true, opted_out_at = NOW(), opt_out_source = 'visitor', updated_at = NOW()
          WHERE mobile = $1 AND opted_out = false
          RETURNING id`,
        [number]
      );
      if (rows.length) {
        await contacts.audit(pool, null, 'opt_out', `Contact #${rows[0].id} asked not to be contacted`, { contact_id: rows[0].id, source: 'visitor' });
      }
      return { message: OPT_OUT_REPLY };
    },
    /** Public. The answer never says whether we know the number or email. */
    requestDataDeletion: async (_, { mobile, email }, { req } = {}) => {
      limiter.deletionRequest(req);
      const typed = String(mobile || '').trim();
      const number = typed.length <= 30 && /^[\d\s+()-]+$/.test(typed) ? contacts.normalizeMobile(typed) : null;
      const address = deletions.normalizeEmail(email);
      if (typed && !number) throw new Error('Enter a valid mobile number');
      if (String(email || '').trim() && !address) throw new Error('Enter a valid email address');
      if (!number && !address) throw new Error('Enter a mobile number or an email address');
      await deletions.add(number, address);
      return { message: DELETION_REPLY };
    },
    approveDataDeletion: async (_, { id }, { req }) => {
      const userId = await adminReady(req);
      const requestId = intId(id, 'request id');
      await deletions.ensureTable();
      await accounts.ensureTables();
      let removeFiles = null;
      const result = await inTransaction(async (client) => {
        const request = await deletions.lockOpen(client, requestId);
        const account = await accounts.findAccount(request.email, client);
        if (account) {
          if (req.trackRole !== 'OWNER') throw new Error('Only the Owner can delete an account');
          const blocked = accounts.blockedReason(account);
          if (blocked) throw new Error(blocked);
          removeFiles = await accounts.eraseAccount(client, account.id);
        }
        const person = request.mobile
          ? (await client.query('SELECT id FROM track_contacts WHERE mobile = $1', [request.mobile])).rows[0]
          : null;
        const forms = person ? await eraseContact(client, person.id) : null;
        await deletions.close(client, requestId, 'done', userId);
        return { contact_id: person ? person.id : null, forms: forms || 0, contact: forms !== null, account: !!account };
      });
      if (removeFiles) await removeFiles();
      const what = [
        result.contact && `contact #${result.contact_id} and their ${result.forms} form(s)`,
        result.account && 'an account',
      ].filter(Boolean).join(' and ');
      await contacts.audit(pool, userId, 'delete', `Data deletion request #${requestId}: ${what ? 'deleted ' + what : 'nothing was found to delete'}`,
        { request_id: requestId, contact_id: result.contact_id, forms: result.forms, account: result.account });
      return result;
    },
    rejectDataDeletion: async (_, { id }, { req }) => {
      const userId = await adminReady(req);
      const requestId = intId(id, 'request id');
      await deletions.ensureTable();
      await inTransaction(async (client) => {
        await deletions.lockOpen(client, requestId);
        await deletions.close(client, requestId, 'rejected', userId);
      });
      await contacts.audit(pool, userId, 'delete', `Data deletion request #${requestId}: rejected, nothing deleted`, { request_id: requestId });
      return true;
    },
    setTrackContactOptOut: async (_, { id, optedOut }, { req }) => {
      const userId = await adminReady(req);
      const contactId = intId(id, 'contact id');
      const { rowCount } = await pool.query(
        optedOut
          ? `UPDATE track_contacts SET opted_out = true, opted_out_at = NOW(), opt_out_source = 'admin', updated_at = NOW() WHERE id = $1`
          : `UPDATE track_contacts SET opted_out = false, opted_out_at = NULL, opt_out_source = NULL, updated_at = NOW() WHERE id = $1`,
        [contactId]
      );
      if (!rowCount) throw new Error('Contact not found');
      await contacts.audit(pool, userId, optedOut ? 'opt_out' : 'opt_in',
        optedOut ? `Marked contact #${contactId} as not to be contacted` : `Cleared the opt-out of contact #${contactId}`,
        { contact_id: contactId, source: 'admin' });
      return contactById(contactId);
    },
    logTrackExport: async (_, { imgParam, kind, rows }, { req }) => {
      const userId = await adminReady(req);
      const what = kind === 'print' ? 'Printed' : 'Exported';
      const n = Math.max(0, Math.min(1e6, parseInt(rows, 10) || 0));
      const poster = String(imgParam || '').slice(0, MAX_ID_LENGTH);
      await contacts.audit(pool, userId, 'export', `${what} ${n} form(s) of poster ${poster}`, { img_id: poster, kind: kind === 'print' ? 'print' : 'excel', rows: n });
      return true;
    },
    setTrackRetention: async (_, { months }, { req }) => {
      const userId = await ownerReady(req);
      const value = months === null || months === undefined ? null : retentionMonths(months);
      await pool.query(
        `INSERT INTO track_settings (key, value, updated_by, updated_at) VALUES ('retention_months', $1, $2, NOW())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
        [JSON.stringify(value), String(userId)]
      );
      await contacts.audit(pool, userId, 'settings', value ? `Set forms to be kept for ${value} months` : 'Set forms to be kept until deleted by hand', { retention_months: value });
      return value;
    },
    runTrackRetention: async (_, __, { req }) => {
      const userId = await ownerReady(req);
      const months = await contacts.getSetting('retention_months');
      if (!Number.isInteger(months)) throw new Error('Set how long to keep forms first');
      const result = await contacts.runRetention(months, userId);
      return { forms: result.forms, people: result.people };
    },
    purgeTrackLeftovers: async (_, { includeDeletedPosters }, { req }) => {
      const userId = await ownerReady(req);
      const cond = includeDeletedPosters ? `(${TRACKING_OFF}) OR ${POSTER_GONE}` : TRACKING_OFF;
      const result = await inTransaction(async (client) => {
        const res = await client.query(
          `DELETE FROM ValueSet WHERE id IN (SELECT vs.id ${LEFTOVER_FROM} WHERE ${cond}) RETURNING contact_id`
        );
        await client.query('DELETE FROM KeySet ks WHERE NOT EXISTS (SELECT 1 FROM ValueSet vs WHERE vs.key_set_id = ks.id)');
        const touched = [...new Set(res.rows.map((r) => r.contact_id).filter(Boolean))];
        const before = touched.length ? (await client.query('SELECT COUNT(*) FROM track_contacts WHERE id = ANY($1::int[])', [touched])).rows[0].count : 0;
        if (touched.length) await dropEmptyContacts(client, touched);
        const after = touched.length ? (await client.query('SELECT COUNT(*) FROM track_contacts WHERE id = ANY($1::int[])', [touched])).rows[0].count : 0;
        return { forms: res.rowCount, people: before - after };
      });
      if (result.forms) {
        await contacts.audit(pool, userId, 'cleanup',
          `Removed ${result.forms} form(s) from posters ${includeDeletedPosters ? 'with tracking off or deleted' : 'with tracking off'}`,
          { ...result, include_deleted_posters: !!includeDeletedPosters });
      }
      return result;
    },
  },
};

module.exports = { resolvers, _test: { contactWhere, dateArg, cleanTags, likeOf } };
