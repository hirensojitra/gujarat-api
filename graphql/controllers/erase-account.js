// Deletes a person's account at their request.
//
// The users_info row itself stays, emptied: posters, folders shared with others
// and logs may point at its id. Everything that says who the person was goes.
const fsPromises = require("fs").promises;
const path = require("path");
const pool = require("../../database");
const { UPLOADS_ROOT, fileOfImage } = require("./image-files");
const security = require("./security-store");

// Where an uploaded picture may be shown. Checked before a person's pictures are deleted.
const PICTURE_USERS = [
  "post_details", "election_post_details", "candidates",
  "political_parties", "organizations", "organization_image_sets",
];

/** The account with this email, or null: { id, name, role, pictures, pictures_used }. */
async function findAccount(email, db = pool) {
  if (!email) return null;
  const { rows } = await db.query(
    `SELECT ui.id, r.code AS role,
            NULLIF(TRIM(COALESCE(ui.firstname, '') || ' ' || COALESCE(ui.lastname, '')), '') AS name
       FROM user_emails ue
       JOIN users_info ui ON ui.id = ue.user_id
       LEFT JOIN roles r ON r.id = ui.role_id
      WHERE LOWER(ue.email) = LOWER($1)
      LIMIT 1`,
    [email]
  );
  if (!rows.length) return null;
  const pictures = await picturesOf(rows[0].id, db);
  return { ...rows[0], pictures: pictures.length, pictures_used: await countUsed(pictures, db) };
}

/** Every picture in the person's own folders. */
async function picturesOf(userId, db) {
  const { rows } = await db.query(
    `SELECT i.id, i.image_url, i.folder_id FROM user_images i JOIN folders f ON f.id = i.folder_id WHERE f.user_id = $1`,
    [userId]
  );
  return rows;
}

/** How many of these pictures a poster, candidate, party or organisation still shows. */
async function countUsed(pictures, db) {
  if (!pictures.length) return 0;
  const used = new Set();
  for (const table of PICTURE_USERS) {
    const there = await db.query("SELECT to_regclass($1) IS NOT NULL AS yes", [table]);
    if (!there.rows[0].yes) continue;
    const { rows } = await db.query(
      `SELECT p.id FROM unnest($1::text[]) AS p(id)
        WHERE EXISTS (SELECT 1 FROM ${table} t WHERE strpos(t::text, '/' || p.id) > 0)`,
      [pictures.map((p) => String(p.id))]
    );
    rows.forEach((r) => used.add(r.id));
  }
  return used.size;
}

/** Why this account can't be deleted from here, or null. */
function blockedReason(account) {
  if (account.role === "OWNER" || account.role === "ADMINISTRATOR") {
    return "This is an administrator's account. Change its role first.";
  }
  if (account.pictures_used) {
    return `${account.pictures_used} of this person's pictures are used on posters or other pages. Replace them there first.`;
  }
  return null;
}

/**
 * Empties the account inside the caller's transaction. Returns a function that
 * removes the files; call it only after the transaction is committed.
 */
async function eraseAccount(client, userId) {
  // One at a time, and with the role and pictures as they are now.
  const { rows } = await client.query("SELECT id FROM users_info WHERE id = $1 FOR UPDATE", [userId]);
  if (!rows.length) throw new Error("Account not found");
  const pictures = await picturesOf(userId, client);
  const folders = await client.query("SELECT id FROM folders WHERE user_id = $1", [userId]);
  const folderIds = folders.rows.map((f) => f.id);

  for (const id of folderIds) {
    await client.query("DELETE FROM folder_shares WHERE folder_id = $1", [id]);
    await client.query("DELETE FROM user_images WHERE folder_id = $1", [id]);
    await client.query("DELETE FROM folders WHERE id = $1", [id]);
  }
  await client.query("DELETE FROM folder_shares WHERE user_id = $1", [userId]);
  await client.query("DELETE FROM user_two_factor WHERE user_id = $1", [userId]);
  await client.query(
    `DELETE FROM sign_in_log WHERE user_id = $1
        OR LOWER(login_id) IN (SELECT LOWER(email) FROM user_emails WHERE user_id = $2)
        OR LOWER(login_id) IN (SELECT LOWER(username) FROM user_usernames WHERE user_id = $2)`,
    [String(userId), userId]
  );
  await client.query("DELETE FROM user_usernames WHERE user_id = $1", [userId]);
  await client.query("DELETE FROM user_emails WHERE user_id = $1", [userId]);
  // No password, and a raised token_version signs out every device.
  // "unknown-" is how accounts without a number are stored at sign-up.
  await client.query(
    `UPDATE users_info
        SET firstname = 'Deleted', middlename = NULL, lastname = 'account',
            number = $2, number_verified = FALSE, birthday = NULL, gender = NULL, marital_status = NULL,
            image = NULL, pass_key = '', token_version = token_version + 1
      WHERE id = $1`,
    [userId, `unknown-${Date.now()}`]
  );

  return async function removeFiles() {
    const files = pictures.map((p) => fileOfImage(p)).filter(Boolean);
    for (const ext of ["jpg", "jpeg", "png"]) {
      files.push(path.join(UPLOADS_ROOT, "profile", path.basename(`${userId}.${ext}`)));
    }
    for (const file of files) {
      await fsPromises.unlink(file).catch((err) => {
        if (err.code !== "ENOENT") console.error("Could not remove a deleted account's file:", err.message);
      });
    }
    for (const id of folderIds) {
      await fsPromises.rmdir(path.join(UPLOADS_ROOT, path.basename(String(id)))).catch(() => {}); // only if now empty
    }
  };
}

module.exports = { findAccount, blockedReason, eraseAccount, ensureTables: security.ensureTables };
