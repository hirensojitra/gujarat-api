const { AuthenticationError } = require("apollo-server-express");
const pool = require("../../database");
const { onlyRoles, ADMINS, OWNER } = require("../controllers/only-roles");
const { orderBy } = require("../controllers/sort");
const { HOME_STATE, ensureStates, withCommonLanguages, cleanName, cleanNames } = require("../controllers/states");

const MAX_AT_ONCE = 200;
const isAdmin = (user) => !!user && ADMINS.includes(user.role);

/** Where each kind of place is kept, and how to reach its state. */
const KINDS = {
  district: { table: "districts", parent: "state_id", stateSql: "SELECT id AS state_id FROM states WHERE id = $1", unique: true },
  city: { table: "cities", parent: "state_id", stateSql: "SELECT id AS state_id FROM states WHERE id = $1", unique: true, metro: true },
  taluka: { table: "talukas", parent: "district_id", stateSql: "SELECT state_id FROM districts WHERE id = $1", unique: true },
  // Two villages of one taluka may share a name.
  village: {
    table: "villages",
    parent: "taluka_id",
    stateSql: "SELECT d.state_id FROM talukas t JOIN districts d ON d.id = t.district_id WHERE t.id = $1",
  },
};

const STATE_SQL = `
  SELECT s.*,
         (SELECT COUNT(*)::int FROM districts d WHERE d.state_id = s.id AND NOT COALESCE(d.is_deleted, FALSE)) AS district_count,
         (SELECT COUNT(*)::int FROM cities c WHERE c.state_id = s.id AND NOT COALESCE(c.is_deleted, FALSE)) AS city_count
    FROM states s`;

const toPlace = (row) => ({
  id: row.id,
  name: row.name || "",
  names: { ...(row.names || {}), ...(row.gu_name ? { gu: row.gu_name } : {}) },
  is_metro: row.is_metro ?? null,
});

/** ids are whole numbers here; anything else can't match a row. */
function rowId(value) {
  if (!/^\d{1,9}$/.test(String(value))) throw new Error("Not found.");
  return Number(value);
}

async function stateById(id) {
  const { rows } = await pool.query(`${STATE_SQL} WHERE s.id = $1`, [id]);
  if (!rows.length) throw new Error("State not found.");
  return rows[0];
}

/** Checks what the Owner typed for a state. */
async function cleanState(input) {
  const code = String(input.code || "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) throw new Error("The state code is two letters, such as GJ.");
  const languages = withCommonLanguages(input.languages);
  const { rows } = await pool.query("SELECT code FROM languages WHERE code = ANY($1)", [languages]);
  const missing = languages.filter((lang) => !rows.some((row) => row.code === lang));
  if (missing.length) throw new Error(`Language not found: ${missing.join(", ")}.`);
  const names = cleanNames(input.names, languages);
  return {
    code,
    name: cleanName(input.name),
    names: Object.fromEntries(Object.entries(names).filter(([, text]) => text)),
    languages,
    active: !!input.is_active,
  };
}

function sayDuplicate(err) {
  if (err.code === "23505") throw new Error("This state is already in the list.");
  throw err;
}

const resolvers = {
  Query: {
    states: async (_, __, { user }) => {
      await ensureStates();
      const { rows } = await pool.query(`${STATE_SQL} WHERE s.is_active OR $1 ORDER BY s.name`, [isAdmin(user)]);
      return rows;
    },

    places: async (_, args, { user }) => {
      if (!isAdmin(user)) throw new AuthenticationError("Please sign in as an Administrator or Owner.");
      await ensureStates();
      const { table, parent } = KINDS[args.kind];
      const parentId = rowId(args.parent_id);
      const limit = Math.min(Math.max(args.limit || 20, 1), 1000);
      const offset = (Math.max(args.page || 1, 1) - 1) * limit;
      const search = String(args.search || "").trim().replace(/[\\%_]/g, "\\$&");
      const where = `${parent} = $1 AND COALESCE(is_deleted, FALSE) = $2
        AND ($3 = '' OR name ILIKE '%' || $3 || '%' OR gu_name ILIKE '%' || $3 || '%'
             OR EXISTS (SELECT 1 FROM jsonb_each_text(names) n WHERE n.value ILIKE '%' || $3 || '%'))`;
      const filter = [parentId, !!args.deleted, search];
      const [list, total, counts] = await Promise.all([
        pool.query(`SELECT * FROM ${table} WHERE ${where} ORDER BY ${orderBy(args)}, id LIMIT $4 OFFSET $5`, [...filter, limit, offset]),
        pool.query(`SELECT COUNT(*)::int AS n FROM ${table} WHERE ${where}`, filter),
        pool.query(
          `SELECT COUNT(*) FILTER (WHERE NOT COALESCE(is_deleted, FALSE))::int AS active, COUNT(*) FILTER (WHERE is_deleted)::int AS deleted
             FROM ${table} WHERE ${parent} = $1`,
          [parentId]
        ),
      ]);
      return {
        items: list.rows.map(toPlace),
        total: total.rows[0].n,
        active_count: counts.rows[0].active,
        deleted_count: counts.rows[0].deleted,
      };
    },
  },

  State: {
    languages: async (state) => {
      const { rows } = await pool.query("SELECT id, code, name, local_name FROM languages WHERE code = ANY($1)", [state.languages]);
      return state.languages.map((code) => rows.find((row) => row.code === code)).filter(Boolean);
    },
  },

  Mutation: {
    // Which languages a state uses decides what its visitors see: the Owner's choice.
    ...onlyRoles(OWNER, {
      createState: async (_, { input }) => {
        await ensureStates();
        const s = await cleanState(input);
        const { rows } = await pool
          .query("INSERT INTO states (code, name, names, languages, is_active) VALUES ($1, $2, $3, $4, $5) RETURNING id", [
            s.code, s.name, s.names, s.languages, s.active,
          ])
          .catch(sayDuplicate);
        return stateById(rows[0].id);
      },

      updateState: async (_, { id, input }) => {
        await ensureStates();
        const before = await stateById(rowId(id));
        const s = await cleanState(input);
        if (before.code === HOME_STATE && (s.code !== HOME_STATE || !s.active)) {
          throw new Error("Gujarat is the main state: it stays on, with the code GJ.");
        }
        await pool
          .query("UPDATE states SET code = $2, name = $3, names = $4, languages = $5, is_active = $6 WHERE id = $1", [
            before.id, s.code, s.name, s.names, s.languages, s.active,
          ])
          .catch(sayDuplicate);
        return stateById(before.id);
      },

      deleteState: async (_, { id }) => {
        await ensureStates();
        const state = await stateById(rowId(id));
        if (state.code === HOME_STATE) throw new Error("Gujarat is the main state and cannot be deleted.");
        const { rowCount } = await pool.query("DELETE FROM states WHERE id = $1", [state.id]).catch((err) => {
          // Deleted ones still belong to the state, so they count too.
          if (err.code === "23503") throw new Error("This state has districts, cities or posters. Turn it off instead.");
          throw err;
        });
        return rowCount > 0;
      },
    }),

    ...onlyRoles(ADMINS, {
      savePlaces: async (_, { kind, parent_id, places }) => {
        await ensureStates();
        const { table, parent, stateSql, unique, metro } = KINDS[kind];
        if (!places.length || places.length > MAX_AT_ONCE) throw new Error(`Save 1 to ${MAX_AT_ONCE} places at a time.`);
        const parentId = rowId(parent_id);
        const db = await pool.connect();
        try {
          await db.query("BEGIN");
          const { rows: found } = await db.query(`SELECT languages FROM states WHERE id = (${stateSql})`, [parentId]);
          if (!found.length) throw new Error("Choose where these places belong.");
          const saved = [];
          for (const place of places) {
            const name = cleanName(place.name);
            const { gu, ...names } = cleanNames(place.names, found[0].languages);
            const id = place.id == null ? null : rowId(place.id);
            if (unique) {
              const { rows: same } = await db.query(
                `SELECT 1 FROM ${table} WHERE ${parent} = $1 AND LOWER(name) = LOWER($2) AND NOT COALESCE(is_deleted, FALSE)
                    AND id IS DISTINCT FROM $3
                    AND NOT EXISTS (SELECT 1 FROM ${table} WHERE id = $3 AND LOWER(name) = LOWER($2)) LIMIT 1`,
                [parentId, name, id]
              );
              if (same.length) throw new Error(`"${name}" is already in the list.`);
            }
            // Languages that were not sent keep the name they have.
            const { rows } = id
              ? await db.query(
                  `UPDATE ${table} SET name = $3, gu_name = COALESCE($4, gu_name), names = names || $5::jsonb
                          ${metro ? ", is_metro = COALESCE($6, is_metro), updated_at = now()" : ""}
                    WHERE id = $1 AND ${parent} = $2 RETURNING *`,
                  [id, parentId, name, gu ?? null, names, ...(metro ? [place.is_metro ?? null] : [])]
                )
              : await db.query(
                  `INSERT INTO ${table} (name, gu_name, names, ${parent}, is_deleted ${metro ? ", is_metro" : ""})
                        VALUES ($1, $2, $3, $4, FALSE ${metro ? ", $5" : ""}) RETURNING *`,
                  [name, gu ?? "", names, parentId, ...(metro ? [!!place.is_metro] : [])]
                );
            if (!rows.length) throw new Error(`"${name}" is no longer in the list.`);
            saved.push(toPlace(rows[0]));
          }
          await db.query("COMMIT");
          return saved;
        } catch (err) {
          await db.query("ROLLBACK").catch(() => {});
          throw err;
        } finally {
          db.release();
        }
      },

      movePlaces: async (_, { kind, ids, parent_id }) => {
        await ensureStates();
        const { table, parent, stateSql, unique } = KINDS[kind];
        if (parent === "state_id") throw new Error("Districts and cities stay in their state.");
        if (ids.length > MAX_AT_ONCE) throw new Error(`Choose up to ${MAX_AT_ONCE} places at a time.`);
        const to = rowId(parent_id);
        const from = ids.map(rowId);
        // A name belongs to a state's languages, so a place cannot leave its state.
        const { rows } = await pool.query(
          `SELECT p.name, (${stateSql}) IS NOT DISTINCT FROM (${stateSql.replace("$1", `p.${parent}`)}) AS same_state,
                  EXISTS (SELECT 1 FROM ${table} o WHERE o.${parent} = $1 AND LOWER(o.name) = LOWER(p.name)
                             AND o.id <> p.id AND NOT COALESCE(o.is_deleted, FALSE)) AS taken
             FROM ${table} p WHERE p.id = ANY($2::int[])`,
          [to, from]
        );
        if (rows.some((row) => !row.same_state)) throw new Error("A place can only move within its state.");
        const taken = unique && rows.find((row) => row.taken);
        if (taken) throw new Error(`"${taken.name}" is already in that list.`);
        const { rowCount } = await pool.query(`UPDATE ${table} SET ${parent} = $1 WHERE id = ANY($2::int[]) AND ${parent} <> $1`, [to, from]);
        return rowCount;
      },

      setPlacesDeleted: async (_, { kind, ids, deleted }) => {
        if (ids.length > MAX_AT_ONCE) throw new Error(`Choose up to ${MAX_AT_ONCE} places at a time.`);
        const { rowCount } = await pool.query(
          `UPDATE ${KINDS[kind].table} SET is_deleted = $2 WHERE id = ANY($1::int[]) AND COALESCE(is_deleted, FALSE) <> $2`,
          [ids.map(rowId), deleted]
        );
        return rowCount;
      },
    }),
  },
};

module.exports = { resolvers };
