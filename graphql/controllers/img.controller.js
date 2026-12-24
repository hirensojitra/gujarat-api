const path = require("path");
const fs = require("fs");
const fsPromises = fs.promises;
const sharp = require("sharp");
const pool = require("../../database");
const limiter = require("./attempt-limiter");
const {
  userId,
  isOwnerRole,
  isViewerRole,
  getFolderAccess,
  requireFolderAccess,
} = require("./folder-access");

// ─── Upload rules ────────────────────────────────────────────
const UPLOADS_ROOT = path.resolve(__dirname, "../../uploads");
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB
// Real image formats only (checked from the file content, not the name).
// SVG is refused: it can carry scripts that would run on the API's domain.
const ALLOWED_FORMATS = { jpeg: ".jpg", png: ".png", webp: ".webp", gif: ".gif" };
const MAX_NAME_LENGTH = 120;
const MAX_BULK = 200;

// ─── Helpers ─────────────────────────────────────────────────
function generateAlphanumericId(length = 5) {
  const characters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let result = "";
  for (let i = 0; i < length; i++) {
    result += characters.charAt(Math.floor(Math.random() * characters.length));
  }
  return result;
}

// Generate an id not yet used in the table (table/column are fixed strings, never user input).
async function generateUniqueId(tableName, columnName) {
  for (;;) {
    const newId = generateAlphanumericId();
    const result = await pool.query(`SELECT 1 FROM ${tableName} WHERE ${columnName} = $1`, [newId]);
    if (result.rows.length === 0) return newId;
  }
}

const ensureDirectoryExists = (dir) => fsPromises.mkdir(dir, { recursive: true });

// Where an image's file is: one rule shared with the picture routes.
const { fileOfImage, pinnedUrlSql } = require("./image-files");

async function removeFile(row) {
  const file = fileOfImage(row);
  if (file) await fsPromises.unlink(file).catch(() => {});
}

function cleanName(name, field = "Name") {
  const trimmed = String(name ?? "").replace(/\s+/g, " ").trim();
  if (!trimmed) throw new Error(`${field} is required.`);
  if (trimmed.length > MAX_NAME_LENGTH) throw new Error(`${field} must be ${MAX_NAME_LENGTH} characters or fewer.`);
  return trimmed;
}

const baseName = (filename) =>
  path.basename(String(filename || "image"), path.extname(String(filename || ""))).slice(0, MAX_NAME_LENGTH) || "image";

/**
 * Stream an upload to `tmpPath`, refusing anything over MAX_UPLOAD_BYTES,
 * then confirm with sharp that it is a real JPEG/PNG/WebP/GIF.
 * Returns { format, ext }. Removes the temp file on any failure.
 */
async function receiveImage(upload, tmpPath) {
  const { createReadStream } = await upload;
  await new Promise((resolve, reject) => {
    let bytes = 0;
    const input = createReadStream();
    const output = fs.createWriteStream(tmpPath);
    input.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes > MAX_UPLOAD_BYTES) {
        input.destroy();
        output.destroy();
        reject(new Error("Image is larger than 10 MB."));
      }
    });
    input.on("error", reject);
    output.on("error", reject);
    output.on("finish", resolve);
    input.pipe(output);
  }).catch(async (err) => {
    await fsPromises.unlink(tmpPath).catch(() => {});
    throw err;
  });

  let format;
  try {
    format = (await sharp(tmpPath).metadata()).format;
  } catch {
    format = null;
  }
  if (!ALLOWED_FORMATS[format]) {
    await fsPromises.unlink(tmpPath).catch(() => {});
    throw new Error("Only JPG, PNG, WebP and GIF images are allowed.");
  }
  return { format, ext: ALLOWED_FORMATS[format] };
}

/** Load images by id and check the user may change each one's folder. */
async function loadEditableImages(imageIds, user) {
  const ids = [...new Set((imageIds || []).map(String))];
  if (ids.length === 0) throw new Error("No images selected.");
  if (ids.length > MAX_BULK) throw new Error(`You can change at most ${MAX_BULK} images at once.`);
  const { rows } = await pool.query("SELECT * FROM user_images WHERE id = ANY($1::varchar[])", [ids]);
  if (rows.length !== ids.length) throw new Error("Some images were not found.");
  const folderIds = [...new Set(rows.map((r) => r.folder_id))];
  for (const folderId of folderIds) await requireFolderAccess(folderId, user, "edit");
  return rows;
}

const imageRow = (r) => ({
  id: r.id,
  folder_id: r.folder_id,
  image_url: r.image_url,
  metadata: r.metadata,
  name: r.name || baseName(r.image_url),
  created_at: r.created_at ? new Date(r.created_at).toISOString() : null,
});

// ─── Image Controller ────────────────────────────────────────
const imageController = {
  // ── Folders ──
  createFolderGraphQL: async (_, { name }, user) => {
    if (isViewerRole(user)) throw new Error("Viewers can't create folders.");
    const folderName = cleanName(name, "Folder name");
    const folderId = await generateUniqueId("folders", "id");
    const { rows } = await pool.query(
      "INSERT INTO folders (id, name, user_id) VALUES ($1, $2, $3) RETURNING *",
      [folderId, folderName, userId(user)]
    );
    return { ...rows[0], access: "manage", is_mine: true, image_count: 0, share_count: 0 };
  },

  renameFolderGraphQL: async (_, { folderId, name }, user) => {
    await requireFolderAccess(folderId, user, "manage");
    await pool.query("UPDATE folders SET name = $1, updated_at = NOW() WHERE id = $2", [
      cleanName(name, "Folder name"),
      folderId,
    ]);
    return true;
  },

  deleteFolderGraphQL: async (_, { folderId }, user) => {
    await requireFolderAccess(folderId, user, "manage");
    // Delete each image's own file: images moved here may live in another
    // folder's directory, and images moved away still use this directory.
    const { rows } = await pool.query("SELECT image_url, folder_id FROM user_images WHERE folder_id = $1", [folderId]);
    await pool.query("DELETE FROM folders WHERE id = $1", [folderId]); // images + shares cascade
    for (const r of rows) await removeFile(r);
    await fsPromises.rmdir(path.join(UPLOADS_ROOT, folderId)).catch(() => {}); // only if now empty
    return true;
  },

  getFoldersGraphQL: async (_, args, user) => {
    if (!user) throw new Error("Authentication required.");
    const { page = 1, limit = 10, search = "", sortBy = "created_at", order = "ASC", scope = "all" } = args;

    const sortFields = { created_at: "f.created_at", updated_at: "f.updated_at", name: "LOWER(f.name)" };
    const sortField = sortFields[sortBy] || "f.created_at";
    const sortOrder = String(order).toLowerCase() === "desc" ? "DESC" : "ASC";
    const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 10, 1), 200);
    const offset = (Math.max(parseInt(page, 10) || 1, 1) - 1) * safeLimit;

    const values = [userId(user), isOwnerRole(user)];
    const where = [];
    // Visible: everything for role OWNER, else own folders + folders shared with me.
    if (scope === "mine") where.push("f.user_id = $1");
    else if (scope === "shared") where.push("fs.user_id IS NOT NULL AND f.user_id <> $1");
    else where.push("($2 OR f.user_id = $1 OR fs.user_id IS NOT NULL)");
    if (search) {
      values.push(`%${search}%`);
      where.push(`f.name ILIKE $${values.length}`);
    }
    const whereSql = `WHERE ${where.join(" AND ")}`;
    const fromSql = `
      FROM folders f
      LEFT JOIN folder_shares fs ON fs.folder_id = f.id AND fs.user_id = $1`;

    const dataSql = `
      SELECT f.id, f.name, f.user_id, f.created_at, f.updated_at,
             CASE WHEN $2 OR f.user_id = $1 THEN 'manage' ELSE fs.permission END AS access,
             (f.user_id = $1) AS is_mine,
             COALESCE(NULLIF(TRIM(COALESCE(o.firstname, '') || ' ' || COALESCE(o.lastname, '')), ''), oe.email) AS owner_name,
             (SELECT COUNT(*) FROM user_images i WHERE i.folder_id = f.id)::int AS image_count,
             (SELECT COUNT(*) FROM folder_shares s WHERE s.folder_id = f.id)::int AS share_count
      ${fromSql}
      LEFT JOIN users_info o ON o.id = f.user_id
      LEFT JOIN user_emails oe ON oe.user_id = o.id AND oe.is_primary = TRUE
      ${whereSql}
      ORDER BY ${sortField} ${sortOrder}, f.id
      LIMIT ${safeLimit} OFFSET ${offset}`;
    const countSql = `SELECT COUNT(*)::int AS n ${fromSql} ${whereSql}`;

    const [dataRes, countRes] = await Promise.all([pool.query(dataSql, values), pool.query(countSql, values)]);
    return {
      folders: dataRes.rows.map((f) => ({ ...f, created_at: new Date(f.created_at).toISOString() })),
      total: countRes.rows[0].n,
    };
  },

  // ── Sharing ──
  getFolderSharesGraphQL: async (_, { folderId }, user) => {
    await requireFolderAccess(folderId, user, "manage");
    const { rows } = await pool.query(
      `SELECT fs.user_id, fs.permission, fs.created_at,
              COALESCE(NULLIF(TRIM(COALESCE(ui.firstname, '') || ' ' || COALESCE(ui.lastname, '')), ''), ue.email) AS name,
              ue.email
         FROM folder_shares fs
         JOIN users_info ui ON ui.id = fs.user_id
         LEFT JOIN user_emails ue ON ue.user_id = ui.id AND ue.is_primary = TRUE
        WHERE fs.folder_id = $1
        ORDER BY fs.created_at`,
      [folderId]
    );
    return rows.map((r) => ({ ...r, created_at: new Date(r.created_at).toISOString() }));
  },

  shareFolderGraphQL: async (_, { folderId, email, permission }, user) => {
    const folder = await requireFolderAccess(folderId, user, "manage");
    if (!["view", "edit"].includes(permission)) throw new Error("Permission must be view or edit.");
    const { rows } = await pool.query(
      "SELECT user_id FROM user_emails WHERE LOWER(email) = LOWER($1) LIMIT 1",
      [String(email || "").trim()]
    );
    // Sharing has to say when no account uses the email, so misses are limited:
    // that stops the share box being used to test which emails have accounts.
    if (!rows.length) {
      limiter.shareLookupMiss(userId(user));
      throw new Error("No PostNew account uses that email.");
    }
    const targetId = rows[0].user_id;
    if (targetId === folder.user_id) throw new Error("That user already owns this folder.");
    await pool.query(
      `INSERT INTO folder_shares (folder_id, user_id, permission, shared_by)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (folder_id, user_id) DO UPDATE SET permission = EXCLUDED.permission`,
      [folderId, targetId, permission, userId(user)]
    );
    return imageController.getFolderSharesGraphQL(_, { folderId }, user);
  },

  unshareFolderGraphQL: async (_, { folderId, userId: targetId }, user) => {
    await requireFolderAccess(folderId, user, "manage");
    await pool.query("DELETE FROM folder_shares WHERE folder_id = $1 AND user_id = $2", [folderId, targetId]);
    return imageController.getFolderSharesGraphQL(_, { folderId }, user);
  },

  // ── Images ──
  getImagesInFolderGraphQL: async (
    _,
    { folderId, page = 1, limit = 10, search = "", sort = "DESC", sortBy = "created_at" },
    user
  ) => {
    if (!folderId) throw new Error("folderId is required");
    await requireFolderAccess(folderId, user, "view");

    const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 10, 1), 200);
    const offset = (Math.max(parseInt(page, 10) || 1, 1) - 1) * safeLimit;
    const orderBy = String(sort).toLowerCase() === "asc" ? "ASC" : "DESC";
    const sortField = sortBy === "name" ? "LOWER(COALESCE(name, image_url))" : "created_at";

    const values = [folderId];
    let filter = "";
    if (search) {
      values.push(`%${search}%`);
      filter = ` AND (COALESCE(name, '') ILIKE $2 OR image_url ILIKE $2)`;
    }
    const [imagesRes, countRes] = await Promise.all([
      pool.query(
        `SELECT * FROM user_images WHERE folder_id = $1${filter}
          ORDER BY ${sortField} ${orderBy}, id LIMIT ${safeLimit} OFFSET ${offset}`,
        values
      ),
      pool.query(`SELECT COUNT(*)::int AS n FROM user_images WHERE folder_id = $1${filter}`, values),
    ]);
    return { images: imagesRes.rows.map(imageRow), total: countRes.rows[0].n };
  },

  uploadImageGraphQL: async (_, { folderId, image, metadata = null, name = null }, user) => {
    await requireFolderAccess(folderId, user, "edit");
    if (!image) throw new Error("No image file provided.");

    const uploadDir = path.join(UPLOADS_ROOT, folderId);
    await ensureDirectoryExists(uploadDir);
    const resolved = await image;
    const randomName = Math.random().toString(36).substring(2, 8);
    const tmpPath = path.join(uploadDir, `.${randomName}.upload`);
    const { ext } = await receiveImage(resolved, tmpPath);
    const newFileName = `${randomName}${ext}`;
    await fsPromises.rename(tmpPath, path.join(uploadDir, newFileName));

    const fileId = await generateUniqueId("user_images", "id");
    const imageUrl = `/uploads/${folderId}/${newFileName}`;
    const imageName = name ? cleanName(name) : baseName(resolved.filename);
    let meta = null;
    if (metadata) {
      try {
        meta = JSON.parse(metadata);
      } catch {
        meta = { note: String(metadata) };
      }
    }
    const { rows } = await pool.query(
      `INSERT INTO user_images (id, folder_id, image_url, metadata, name, uploaded_by)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [fileId, folderId, imageUrl, meta, imageName, userId(user)]
    );
    return imageRow(rows[0]);
  },

  renameImageGraphQL: async (_, { imageId, name }, user) => {
    const [img] = await loadEditableImages([imageId], user);
    const { rows } = await pool.query(
      "UPDATE user_images SET name = $1, updated_at = NOW() WHERE id = $2 RETURNING *",
      [cleanName(name), img.id]
    );
    return imageRow(rows[0]);
  },

  moveImagesGraphQL: async (_, { imageIds, targetFolderId }, user) => {
    const imgs = await loadEditableImages(imageIds, user);
    await requireFolderAccess(targetFolderId, user, "edit");
    // The file stays where it is, so every poster already using its link keeps
    // working. Older URLs don't name their folder, so it is written in first.
    const { rowCount } = await pool.query(
      `UPDATE user_images SET image_url = ${pinnedUrlSql}, folder_id = $1, updated_at = NOW()
        WHERE id = ANY($2::varchar[])`,
      [targetFolderId, imgs.map((i) => i.id)]
    );
    return rowCount;
  },

  deleteImagesGraphQL: async (_, { imageIds }, user) => {
    const imgs = await loadEditableImages(imageIds, user);
    await pool.query("DELETE FROM user_images WHERE id = ANY($1::varchar[])", [imgs.map((i) => i.id)]);
    for (const img of imgs) await removeFile(img);
    return imgs.length;
  },

  deleteImageGraphQL: async (_, { folderId, imageId }, user) => {
    const { rows } = await pool.query("SELECT id FROM user_images WHERE id = $1 AND folder_id = $2", [
      imageId,
      folderId,
    ]);
    if (!rows.length) throw new Error("Image not found");
    await imageController.deleteImagesGraphQL(_, { imageIds: [imageId] }, user);
    return true;
  },

  refreshImageGraphQL: async (_, { imageId, folderId, image }, user) => {
    const [img] = await loadEditableImages([imageId], user);
    if (img.folder_id !== folderId) throw new Error("Image not found");
    const target = fileOfImage(img);
    if (!target) throw new Error("Image file path is invalid.");
    await ensureDirectoryExists(path.dirname(target));

    const tmpPath = `${target}.upload`;
    const { ext } = await receiveImage(await image, tmpPath);
    // Replace in place under the same URL, so posters pick up the new picture.
    const sameType = path.extname(target).toLowerCase().replace(".jpeg", ".jpg") === ext;
    if (!sameType) {
      await fsPromises.unlink(tmpPath).catch(() => {});
      throw new Error(`Replace with the same type of image (${path.extname(target).slice(1).toUpperCase()}).`);
    }
    await fsPromises.rename(tmpPath, target);
    await pool.query("UPDATE user_images SET updated_at = NOW() WHERE id = $1", [img.id]);
    return { id: imageId, imageUrl: img.image_url, message: "Image replaced successfully" };
  },

  getImageUrlGraphQL: async (imageId, user) => {
    const { rows } = await pool.query("SELECT image_url, folder_id FROM user_images WHERE id = $1", [imageId]);
    if (!rows.length) throw new Error("Image not found");
    await requireFolderAccess(rows[0].folder_id, user, "view");
    return rows[0].image_url;
  },
};

module.exports = imageController;
module.exports.getFolderAccess = getFolderAccess;
