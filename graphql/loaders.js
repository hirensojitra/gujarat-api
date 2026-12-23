// Per-request batching for GraphQL field resolvers.
//
// A list of 23 candidates used to ask the database for each candidate's party,
// organization, zone ... one row at a time (about 200 round trips). A loader
// collects every id asked for while the current request is being resolved and
// fetches them with one `WHERE id = ANY($1)` query, then answers each caller
// from that result. Results are kept only for the one request (the GraphQL
// context object), so nothing goes stale between requests.

const STORE = Symbol("loaders");

function makeLoader(batchFn) {
  const cache = new Map(); // key -> Promise
  let queue = null; // Map key -> {resolve, reject}

  function flush(q) {
    const keys = [...q.keys()];
    Promise.resolve()
      .then(() => batchFn(keys))
      .then(
        (results) => {
          for (const k of keys) q.get(k).resolve(results.has(k) ? results.get(k) : null);
        },
        (err) => {
          for (const k of keys) {
            cache.delete(k); // allow a later retry in the same request
            q.get(k).reject(err);
          }
        }
      );
  }

  return {
    load(id) {
      if (id === null || id === undefined || id === "") return Promise.resolve(null);
      const key = String(id);
      if (cache.has(key)) return cache.get(key);
      const p = new Promise((resolve, reject) => {
        if (!queue) {
          queue = new Map();
          const q = queue;
          // setImmediate runs after every resolver of this pass has queued its id.
          setImmediate(() => {
            queue = null;
            flush(q);
          });
        }
        queue.set(key, { resolve, reject });
      });
      cache.set(key, p);
      return p;
    },
  };
}

// Allow-listed tables: the name is never taken from user input.
const BY_ID_TABLES = new Set([
  "political_parties",
  "organizations",
  "elections",
  "electoral_zones",
  "districts",
  "talukas",
  "villages",
  "cities",
  "organization_image_sets",
  "delimitation_sets",
]);

function store(ctx) {
  if (!ctx || typeof ctx !== "object") return null;
  if (!ctx[STORE]) ctx[STORE] = new Map();
  return ctx[STORE];
}

/** Load one row of `table` by its id, batched with every other request for that table. */
function rowById(ctx, pool, table, id) {
  if (!BY_ID_TABLES.has(table)) throw new Error(`No loader for table ${table}`);
  const s = store(ctx);
  // Without a context (should not happen) fall back to a plain query.
  if (!s) {
    if (id === null || id === undefined || id === "") return Promise.resolve(null);
    return pool.query(`SELECT * FROM ${table} WHERE id = $1`, [id]).then((r) => r.rows[0] || null);
  }
  const name = `byId:${table}`;
  if (!s.has(name)) {
    s.set(
      name,
      makeLoader(async (ids) => {
        const { rows } = await pool.query(`SELECT * FROM ${table} WHERE id = ANY($1)`, [ids]);
        return new Map(rows.map((r) => [String(r.id), r]));
      })
    );
  }
  return s.get(name).load(id);
}

/** A candidate's photo sets (live sets only, in set order), batched by candidate id. */
function candidateImageSets(ctx, pool, candidateId) {
  const s = store(ctx);
  const run = async (ids) => {
    const { rows } = await pool.query(
      `SELECT cis.* FROM candidate_image_sets cis
         JOIN organization_image_sets ois ON ois.id = cis.org_image_set_id
        WHERE cis.candidate_id = ANY($1) AND ois.is_deleted = false
        ORDER BY ois.set_index`,
      [ids]
    );
    const m = new Map(ids.map((k) => [k, []]));
    for (const r of rows) m.get(String(r.candidate_id))?.push(r);
    return m;
  };
  if (!s) return run([String(candidateId)]).then((m) => m.get(String(candidateId)) || []);
  if (!s.has("candidateImageSets")) s.set("candidateImageSets", makeLoader(run));
  return s.get("candidateImageSets").load(candidateId).then((v) => v || []);
}

module.exports = { rowById, candidateImageSets, makeLoader };
