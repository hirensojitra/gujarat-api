/**
 * Rewrites data[].text.fontSizeAdjust values of 0 / "0" / "" to null.
 *
 * Why: `font-size-adjust: 0` means zero-height text (it is not "none").
 * iPhone Safari applies it, so user text on posters disappears there.
 *
 * Tables: post_details, and election_post_details if it exists.
 * Order of the data[] array and every other field are kept as they are.
 *
 * Usage:
 *   node migrations/fix_font_size_adjust.js           # dry run: counts only, changes nothing
 *   node migrations/fix_font_size_adjust.js --apply   # rewrite rows, in one transaction
 */
require('dotenv').config();
const { Pool } = require('pg');

const APPLY = process.argv.includes('--apply');
const TABLES = ['post_details', 'election_post_details'];

// jsonb equality is numeric for numbers, so '0' also matches 0.0
const BAD_VALUES = `('0'::jsonb, '"0"'::jsonb, '""'::jsonb)`;

const pool = new Pool({
  user: process.env.DB_USERNAME,
  host: process.env.DB_HOST,
  database: process.env.DB_DBNAME,
  password: process.env.DB_PASSWORD,
  port: process.env.DB_PORT || 5432,
  ssl: { rejectUnauthorized: false },
});

const affectedWhere = `
  jsonb_typeof(p.data) = 'array'
  AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(p.data) e(elem)
    WHERE e.elem->'text'->'fontSizeAdjust' IN ${BAD_VALUES}
  )`;

async function tableExists(client, table) {
  const r = await client.query(
    `SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = $1`,
    [table]
  );
  return r.rowCount > 0;
}

async function run() {
  const client = await pool.connect();
  try {
    console.log(APPLY ? 'Mode: APPLY (rows will be rewritten)' : 'Mode: DRY RUN (nothing is changed)');
    if (APPLY) await client.query('BEGIN');

    for (const table of TABLES) {
      if (!(await tableExists(client, table))) {
        console.log(`- ${table}: table not found, skipped`);
        continue;
      }

      const counts = await client.query(`
        SELECT
          (SELECT count(*) FROM ${table} p WHERE ${affectedWhere}) AS rows,
          (SELECT count(*) FROM ${table} p, jsonb_array_elements(p.data) e(elem)
            WHERE jsonb_typeof(p.data) = 'array'
              AND e.elem->'text'->'fontSizeAdjust' IN ${BAD_VALUES}) AS text_items,
          (SELECT count(*) FROM ${table} p WHERE jsonb_typeof(p.data) <> 'array') AS non_array_rows
      `);
      const { rows, text_items, non_array_rows } = counts.rows[0];
      console.log(`- ${table}: ${rows} post(s), ${text_items} text item(s) to fix` +
        (Number(non_array_rows) ? `; ${non_array_rows} row(s) whose data is not an array were left alone` : ''));

      const sample = await client.query(
        `SELECT id FROM ${table} p WHERE ${affectedWhere} ORDER BY id LIMIT 10`
      );
      if (sample.rowCount) {
        console.log(`  sample ids: ${sample.rows.map((r) => r.id).join(', ')}`);
      }

      if (APPLY && Number(rows) > 0) {
        const res = await client.query(`
          UPDATE ${table} p
             SET data = (
               SELECT jsonb_agg(
                        CASE
                          WHEN e.elem->'text'->'fontSizeAdjust' IN ${BAD_VALUES}
                            THEN jsonb_set(e.elem, '{text,fontSizeAdjust}', 'null'::jsonb)
                          ELSE e.elem
                        END
                        ORDER BY e.ord)
                 FROM jsonb_array_elements(p.data) WITH ORDINALITY AS e(elem, ord)
             )
           WHERE ${affectedWhere}
        `);
        console.log(`  updated ${res.rowCount} row(s)`);
      }
    }

    if (APPLY) {
      await client.query('COMMIT');
      console.log('Committed.');
    } else {
      console.log('Dry run finished. Re-run with --apply to write the changes.');
    }
  } catch (err) {
    if (APPLY) await client.query('ROLLBACK').catch(() => {});
    console.error('Failed, nothing was changed:', err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

run();
