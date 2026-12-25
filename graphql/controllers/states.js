// States, and the languages each one uses.
//
// Every state has English first and Hindi last; its own languages come between
// them, so Gujarat is en, gu, hi and Maharashtra en, mr, hi. Districts and
// cities belong to a state; talukas and villages follow their district.
//
// Place names: English in `name`, Gujarati in `gu_name` (posters already use
// it), every other language in `names`, e.g. {"mr": "पुणे", "hi": "पुणे"}.
const pool = require("../../database");

/** Everything entered before there were states is in Gujarat. */
const HOME_STATE = "GJ";

const SETUP_SQL = `
  CREATE TABLE IF NOT EXISTS states (
    id         SERIAL PRIMARY KEY,
    code       TEXT NOT NULL UNIQUE,
    name       TEXT NOT NULL,
    names      JSONB NOT NULL DEFAULT '{}',
    languages  TEXT[] NOT NULL,
    is_active  BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  INSERT INTO states (code, name, names, languages, is_active)
       VALUES ('${HOME_STATE}', 'Gujarat', '{"gu": "ગુજરાત", "hi": "गुजरात"}', '{en,gu,hi}', TRUE)
  ON CONFLICT (code) DO NOTHING;
  ALTER TABLE districts ADD COLUMN IF NOT EXISTS state_id INTEGER REFERENCES states(id);
  ALTER TABLE cities    ADD COLUMN IF NOT EXISTS state_id INTEGER REFERENCES states(id);
  ALTER TABLE districts ADD COLUMN IF NOT EXISTS names JSONB NOT NULL DEFAULT '{}';
  ALTER TABLE cities    ADD COLUMN IF NOT EXISTS names JSONB NOT NULL DEFAULT '{}';
  ALTER TABLE talukas   ADD COLUMN IF NOT EXISTS names JSONB NOT NULL DEFAULT '{}';
  ALTER TABLE villages  ADD COLUMN IF NOT EXISTS names JSONB NOT NULL DEFAULT '{}';
  UPDATE districts SET state_id = (SELECT id FROM states WHERE code = '${HOME_STATE}') WHERE state_id IS NULL;
  UPDATE cities    SET state_id = (SELECT id FROM states WHERE code = '${HOME_STATE}') WHERE state_id IS NULL;
`;

/** Runs a setup once at a time, all of it or nothing. */
async function inTransaction(name, sql) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    // Give up rather than hold up the poster forms, which read these tables.
    await db.query("SET LOCAL lock_timeout = '5s'");
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [name]);
    await db.query(sql);
    await db.query("COMMIT");
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    db.release();
  }
}

let ready = null;
/** Makes sure the tables and columns exist. Safe to call often. */
function ensureStates() {
  ready =
    ready ||
    inTransaction("states-setup", SETUP_SQL).catch((err) => {
      ready = null; // try again on a later request
      console.error("States are not available:", err.message);
      throw new Error("States are not available right now. Try again shortly.");
    });
  return ready;
}

/**
 * The state a district list is for: the one asked for, else Gujarat. Older
 * poster forms and pages do not name a state and expect Gujarat's districts.
 * null (no filter) if states could not be set up, so those forms keep working.
 */
async function stateIdOrHome(stateId) {
  if (stateId) return stateId;
  try {
    await ensureStates();
    const { rows } = await pool.query("SELECT id FROM states WHERE code = $1", [HOME_STATE]);
    return rows.length ? rows[0].id : null;
  } catch {
    return null;
  }
}

// A poster belongs to one state, or to all of them (NULL). Those made before
// there were states are Gujarat's; that is written only once, with the column,
// because NULL means "all states" afterwards.
const POSTERS_SQL = `
  DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                    WHERE table_schema = current_schema() AND table_name = 'post_details' AND column_name = 'state_id') THEN
      ALTER TABLE post_details ADD COLUMN state_id INTEGER REFERENCES states(id);
      UPDATE post_details SET state_id = (SELECT id FROM states WHERE code = '${HOME_STATE}');
    END IF;
  END $$;
`;

let postersReady = null;
/** Makes sure posters can have a state. Apart from ensureStates, so a problem here leaves the rest working. */
function ensurePosterStates() {
  postersReady =
    postersReady ||
    ensureStates()
      .then(() => inTransaction("poster-states-setup", POSTERS_SQL))
      .catch((err) => {
        postersReady = null;
        console.error("Posters have no states:", err.message);
        throw new Error("States are not available right now. Try again shortly.");
      });
  return postersReady;
}

/** The id of the state with this code, or of Gujarat if there is none (or, for visitors, if it is off). */
async function stateIdFor(code, { onlyActive = false } = {}) {
  const { rows } = await pool.query(
    `SELECT id FROM states WHERE (code = $1 AND (is_active OR NOT $2)) OR code = '${HOME_STATE}'
      ORDER BY (code = $1) DESC LIMIT 1`,
    [String(code || "").toUpperCase(), onlyActive]
  );
  return rows.length ? rows[0].id : null;
}

/** en first, hi last, the state's own languages between them. */
function withCommonLanguages(own) {
  return ["en", ...new Set((own || []).filter((code) => code !== "en" && code !== "hi")), "hi"];
}

const MAX_NAME = 255;

/** A trimmed, non-empty English name. */
function cleanName(value) {
  const name = String(value || "").trim().replace(/\s+/g, " ");
  if (!name) throw new Error("The English name is needed.");
  if (name.length > MAX_NAME) throw new Error("A name is too long.");
  return name;
}

/** Names by language, only in `languages` (English is kept in `name`). Empty text clears a name. */
function cleanNames(names, languages) {
  if (names == null) return {};
  if (typeof names !== "object" || Array.isArray(names)) throw new Error("Names must be listed by language.");
  const clean = {};
  for (const [lang, value] of Object.entries(names)) {
    if (lang === "en" || !languages.includes(lang)) throw new Error(`This state does not use the language "${lang}".`);
    const text = String(value ?? "").trim().replace(/\s+/g, " ");
    if (text.length > MAX_NAME) throw new Error("A name is too long.");
    clean[lang] = text;
  }
  return clean;
}

module.exports = { HOME_STATE, ensureStates, ensurePosterStates, stateIdFor, stateIdOrHome, withCommonLanguages, cleanName, cleanNames };
