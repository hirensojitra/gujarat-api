/**
 * Image Manager upgrade: folder sharing + image names.
 *
 * Only ADDS things; nothing existing is changed or removed:
 *   1. folder_shares table: which user a folder is shared with, as 'view' or 'edit'.
 *      Rows disappear automatically when the folder or the user is deleted.
 *   2. user_images.name          readable image name (null = show the file name)
 *   3. user_images.uploaded_by   who uploaded the image (null for older images)
 *
 * Safe to run more than once (IF NOT EXISTS everywhere).
 *
 * Usage (from backend/):
 *   node migrations/add_folder_sharing.js           # dry run: shows the SQL and current state
 *   node migrations/add_folder_sharing.js --apply   # runs it in one transaction
 */
require("dotenv").config();
const pool = require("../database");

const APPLY = process.argv.includes("--apply");

const STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS folder_shares (
     folder_id  TEXT      NOT NULL REFERENCES folders(id)    ON DELETE CASCADE,
     user_id    UUID      NOT NULL REFERENCES users_info(id) ON DELETE CASCADE,
     permission TEXT      NOT NULL CHECK (permission IN ('view', 'edit')),
     shared_by  UUID          NULL REFERENCES users_info(id) ON DELETE SET NULL,
     created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
     PRIMARY KEY (folder_id, user_id)
   )`,
  `CREATE INDEX IF NOT EXISTS folder_shares_user_idx ON folder_shares (user_id)`,
  `ALTER TABLE user_images ADD COLUMN IF NOT EXISTS name TEXT NULL`,
  `ALTER TABLE user_images ADD COLUMN IF NOT EXISTS uploaded_by UUID NULL REFERENCES users_info(id) ON DELETE SET NULL`,
  `CREATE INDEX IF NOT EXISTS user_images_folder_idx ON user_images (folder_id, created_at)`,
];

async function state(client) {
  const t = await client.query(
    `SELECT to_regclass('public.folder_shares') IS NOT NULL AS shares_table,
            EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_name = 'user_images' AND column_name = 'name') AS name_col,
            EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_name = 'user_images' AND column_name = 'uploaded_by') AS uploaded_by_col,
            (SELECT COUNT(*) FROM folders)::int AS folders,
            (SELECT COUNT(*) FROM user_images)::int AS images`
  );
  return t.rows[0];
}

(async () => {
  const client = await pool.connect();
  try {
    console.log(APPLY ? "MODE: APPLY" : "MODE: DRY RUN (add --apply to run)");
    console.log("Before:", await state(client));
    console.log("\nSQL:");
    STATEMENTS.forEach((s) => console.log(s.replace(/\s+/g, " ") + ";"));

    if (!APPLY) return;

    await client.query("BEGIN");
    for (const s of STATEMENTS) await client.query(s);
    await client.query("COMMIT");
    console.log("\nApplied. After:", await state(client));
  } catch (err) {
    if (APPLY) await client.query("ROLLBACK").catch(() => {});
    console.error("FAILED, nothing changed:", err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
})();
