const pool = require('../../database');
const { verifyRequest, verifyRequestVerified } = require('../controllers/session-token');
const limiter = require('../controllers/attempt-limiter');

// Limits for what a poster page may save with one form submission.
const MAX_ID_LENGTH = 255;
const MAX_FIELDS = 60;
const MAX_KEY_LENGTH = 200;
const MAX_VALUE_LENGTH = 2000;
const MAX_TOTAL_BYTES = 20000;

/** Only a signed-in Administrator or Owner may read or delete tracking data. */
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
}

// The lookups below filter on these columns; create the indexes once per process.
let indexesReady = null;
function ensureIndexes() {
  if (!indexesReady) {
    indexesReady = pool
      .query(
        `CREATE INDEX IF NOT EXISTS keyset_img_id_idx ON KeySet (img_id);
         CREATE INDEX IF NOT EXISTS valueset_key_set_id_idx ON ValueSet (key_set_id);`
      )
      .catch((err) => {
        console.error('Tracking indexes could not be created:', err.message);
        indexesReady = null; // try again next time
      });
  }
  return indexesReady;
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

const resolvers = {
  Query: {
    getTrackData: async (_, { imgParam }, { req }) => {
      await ensureAdmin(req);
      await ensureIndexes();
      try {
        const result = await pool.query(
          `SELECT vs.id, vs.key_set_id, vs.value_data, vs.timestamp
             FROM KeySet ks
             JOIN ValueSet vs ON ks.id = vs.key_set_id
            WHERE ks.img_id = $1
            ORDER BY vs.timestamp DESC`,
          [imgParam]
        );
        return result.rows.map((row) => ({
          id: row.id,
          key_set_id: row.key_set_id,
          value_data: row.value_data,
          timestamp: toIso(row.timestamp),
        }));
      } catch (error) {
        console.error('Error fetching track data:', error);
        throw new Error('Failed to fetch track data');
      }
    },
    getAllTrackedPosters: async (_, __, { req }) => {
      await ensureAdmin(req);
      await ensureIndexes();
      try {
        const result = await pool.query(`
          SELECT ks.img_id, COUNT(vs.id) AS total_downloads, MAX(vs.timestamp) AS latest_download
            FROM KeySet ks
            JOIN ValueSet vs ON ks.id = vs.key_set_id
           GROUP BY ks.img_id
           ORDER BY latest_download DESC
        `);
        return result.rows.map((row) => ({
          img_id: row.img_id,
          total_downloads: parseInt(row.total_downloads, 10),
          latest_download: toIso(row.latest_download),
        }));
      } catch (error) {
        console.error('Error fetching all tracked posters:', error);
        throw new Error('Failed to fetch all tracked posters');
      }
    },
  },
  Mutation: {
    // Public on purpose: the poster page saves the form when someone generates a poster.
    saveTrackData: async (_, { input }, { req } = {}) => {
      const { formData, imgParam } = input || {};
      if (!imgParam || typeof imgParam !== 'string' || imgParam.length > MAX_ID_LENGTH) {
        throw new Error('imgParam is required');
      }
      const clean = cleanFormData(formData);
      limiter.trackFromIp(req);
      await ensureIndexes();

      const client = await pool.connect();
      try {
        const poster = await client.query(
          'SELECT track FROM post_details WHERE id = $1 AND deleted = false',
          [imgParam]
        );
        if (!poster.rows.length) throw new Error('Poster not found');
        // Only posters with tracking switched on keep what visitors typed.
        if (poster.rows[0].track !== true) return { message: 'Tracking is off for this poster' };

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

        await client.query(
          'INSERT INTO ValueSet (key_set_id, value_data) VALUES ($1, $2)',
          [keySetId, JSON.stringify(clean)]
        );
        return { message: 'Data saved successfully to database' };
      } catch (error) {
        if (error.message === 'Poster not found') throw error;
        console.error('Error saving track data:', error);
        throw new Error('Failed to save data');
      } finally {
        client.release();
      }
    },
    deleteTrackData: async (_, { imgParam }, { req }) => {
      await ensureAdmin(req);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const keySets = await client.query('SELECT id FROM KeySet WHERE img_id = $1', [imgParam]);
        let deleted = 0;
        if (keySets.rows.length > 0) {
          const keySetIds = keySets.rows.map((row) => row.id);
          const res = await client.query('DELETE FROM ValueSet WHERE key_set_id = ANY($1::int[])', [keySetIds]);
          deleted = res.rowCount;
          await client.query('DELETE FROM KeySet WHERE img_id = $1', [imgParam]);
        }
        await client.query('COMMIT');
        return {
          message: deleted
            ? `Deleted ${deleted} tracking record${deleted === 1 ? '' : 's'}`
            : 'No tracking data found for this poster',
        };
      } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error deleting track data:', error);
        throw new Error('Failed to delete tracking data');
      } finally {
        client.release();
      }
    },
  },
};

module.exports = { resolvers };
