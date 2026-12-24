// REST routes behind the older "User Images" page (/user-img).
//
// Same rules as the Image Manager (graphql/controllers/folder-access.js):
// the user always comes from the session (req.user, set by requireUser),
// never from a user id the browser sends. Folder owners and role OWNER
// manage a folder; a share gives 'view' or 'edit'; anyone else is told the
// folder doesn't exist.
//
// GET /uploads/:imageId stays public: posters show these pictures.
const path = require("path");
const fs = require("fs");
const fsPromises = fs.promises;
const crypto = require("crypto");
const pool = require("../database/index");
const multer = require("multer");
const sharp = require("sharp");
const { userId, isViewerRole, requireFolderAccess } = require("../graphql/controllers/folder-access");

const UPLOADS_ROOT = path.resolve(__dirname, "../uploads");
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB, as in the Image Manager
// Checked from the file content, not its name. SVG is refused: it can carry scripts.
const ALLOWED_FORMATS = { jpeg: ".jpg", png: ".png", webp: ".webp", gif: ".gif" };
const MAX_NAME_LENGTH = 120;
const ID_PATTERN = /^[A-Za-z0-9]{1,32}$/;

const MIME_TYPES = {
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  bmp: "image/bmp",
};
const VALID_FORMATS = Object.keys(MIME_TYPES);

// Sorting comes from the browser, so only these exact columns and directions.
const FOLDER_SORT = { created_at: "created_at", name: "name", updated_at: "updated_at" };
const direction = (order) => (String(order).toLowerCase() === "desc" ? "DESC" : "ASC");

// The upload is held in memory (at most 10 MB) until the folder is checked.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
});

function receiveFile(req, res, next) {
  upload.single("image")(req, res, (err) => {
    if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
      return res.status(413).json({ error: "Image is larger than 10 MB." });
    }
    if (err) return res.status(400).json({ error: "The image could not be read." });
    next();
  });
}

const page = (value, fallback, max) => {
  const n = parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : fallback;
};

function cleanName(name) {
  const trimmed = String(name ?? "").replace(/\s+/g, " ").trim();
  if (!trimmed) return { error: "Folder name is required." };
  if (trimmed.length > MAX_NAME_LENGTH) return { error: `Folder name must be ${MAX_NAME_LENGTH} characters or fewer.` };
  return { name: trimmed };
}

async function generateUniqueId(tableName) {
  // tableName is a fixed string from this file, never user input.
  for (;;) {
    const id = Array.from(crypto.randomBytes(5), (b) =>
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"[b % 62]
    ).join("");
    const { rows } = await pool.query(`SELECT 1 FROM ${tableName} WHERE id = $1`, [id]);
    if (!rows.length) return id;
  }
}

/** The image's file on disk, or null if its URL points outside uploads/. */
function fileOf(row) {
  const name = path.basename(String(row.image_url || ""));
  if (!name || !ID_PATTERN.test(String(row.folder_id))) return null;
  // Older rows store /uploads/<file>; newer ones /uploads/<folder>/<file>. Both live in uploads/<folder>/.
  const abs = path.resolve(UPLOADS_ROOT, String(row.folder_id), name);
  return abs.startsWith(UPLOADS_ROOT + path.sep) ? abs : null;
}

/** Confirm the uploaded bytes are a real JPEG/PNG/WebP/GIF; returns its file extension. */
async function imageExtension(buffer) {
  let format = null;
  try {
    format = (await sharp(buffer).metadata()).format;
  } catch {
    format = null;
  }
  return ALLOWED_FORMATS[format] || null;
}

/** Answer with the folder-access error: 404 for a folder you can't see, 403 for too little access. */
function accessError(res, err) {
  const msg = err && err.message ? err.message : "Folder not found.";
  if (/not found/i.test(msg)) return res.status(404).json({ error: "Folder not found." });
  if (/permission/i.test(msg)) return res.status(403).json({ error: msg });
  console.error("user-img:", err);
  return res.status(500).json({ error: "Something went wrong." });
}

async function folderFor(req, res, needed) {
  const { folderId } = req.params;
  if (!ID_PATTERN.test(String(folderId))) {
    res.status(404).json({ error: "Folder not found." });
    return null;
  }
  try {
    return await requireFolderAccess(folderId, req.user, needed);
  } catch (err) {
    accessError(res, err);
    return null;
  }
}

const userImgController = {
  createFolder: async (req, res) => {
    if (isViewerRole(req.user)) return res.status(403).json({ error: "Viewers can't create folders." });
    const { name, error } = cleanName(req.body?.folderName);
    if (error) return res.status(400).json({ error });
    try {
      const folderId = await generateUniqueId("folders");
      const { rows } = await pool.query(
        "INSERT INTO folders (id, name, user_id) VALUES ($1, $2, $3) RETURNING created_at",
        [folderId, name, userId(req.user)]
      );
      await fsPromises.mkdir(path.join(UPLOADS_ROOT, folderId), { recursive: true });
      res.status(201).json({ message: "Folder created", folderId, createdAt: rows[0].created_at });
    } catch (err) {
      console.error("Error creating folder:", err);
      res.status(500).json({ error: "Error creating folder" });
    }
  },

  // The signed-in user's own folders.
  getFolders: async (req, res) => {
    const limit = page(req.query.limit, 10, 100);
    const offset = (page(req.query.page, 1, 100000) - 1) * limit;
    const sortBy = FOLDER_SORT[req.query.sortBy] || "created_at";
    const search = String(req.query.search || "").slice(0, MAX_NAME_LENGTH);
    try {
      const { rows } = await pool.query(
        `SELECT * FROM folders
          WHERE user_id = $1 AND name ILIKE $2
          ORDER BY ${sortBy} ${direction(req.query.order)}
          LIMIT $3 OFFSET $4`,
        [userId(req.user), `%${search}%`, limit, offset]
      );
      res.status(200).json({ folders: rows });
    } catch (err) {
      console.error("Error fetching folders:", err);
      res.status(500).json({ error: "Error fetching folders" });
    }
  },

  getTotalFolderCount: async (req, res) => {
    const search = String(req.query.search || "").slice(0, MAX_NAME_LENGTH);
    try {
      const { rows } = await pool.query(
        "SELECT COUNT(*)::int AS count FROM folders WHERE user_id = $1 AND name ILIKE $2",
        [userId(req.user), `%${search}%`]
      );
      res.json({ count: rows[0].count });
    } catch (err) {
      console.error("Error fetching total folder count:", err);
      res.status(500).json({ error: "Internal Server Error" });
    }
  },

  getImagesInFolder: async (req, res) => {
    const folder = await folderFor(req, res, "view");
    if (!folder) return;
    const limit = page(req.query.limit, 10, 100);
    const offset = (page(req.query.page, 1, 100000) - 1) * limit;
    const search = String(req.query.search || "").slice(0, MAX_NAME_LENGTH);
    try {
      const { rows } = await pool.query(
        `SELECT * FROM user_images
          WHERE folder_id = $1 AND image_url ILIKE $2
          ORDER BY image_url ${direction(req.query.sort)}
          LIMIT $3 OFFSET $4`,
        [folder.id, `%${search}%`, limit, offset]
      );
      res.status(200).json({ images: rows });
    } catch (err) {
      console.error("Error fetching images:", err);
      res.status(500).json({ error: "Error fetching images" });
    }
  },

  getTotalImageCountInFolder: async (req, res) => {
    const folder = await folderFor(req, res, "view");
    if (!folder) return;
    const search = String(req.query.search || "").slice(0, MAX_NAME_LENGTH);
    try {
      const { rows } = await pool.query(
        "SELECT COUNT(*)::int AS count FROM user_images WHERE folder_id = $1 AND image_url ILIKE $2",
        [folder.id, `%${search}%`]
      );
      res.status(200).json({ totalCount: rows[0].count });
    } catch (err) {
      console.error("Error fetching image count:", err);
      res.status(500).json({ error: "Error fetching image count" });
    }
  },

  uploadImage: [
    receiveFile,
    async (req, res) => {
      const folder = await folderFor(req, res, "edit");
      if (!folder) return;
      if (!req.file) return res.status(400).json({ error: "Choose an image to upload." });
      const ext = await imageExtension(req.file.buffer);
      if (!ext) return res.status(400).json({ error: "Only JPG, PNG, WebP and GIF images are allowed." });
      try {
        const dir = path.join(UPLOADS_ROOT, folder.id);
        await fsPromises.mkdir(dir, { recursive: true });
        const fileName = `${crypto.randomBytes(6).toString("hex")}${ext}`;
        await fsPromises.writeFile(path.join(dir, fileName), req.file.buffer);
        const imageId = await generateUniqueId("user_images");
        const imageUrl = `/uploads/${folder.id}/${fileName}`;
        const name =
          path.basename(String(req.file.originalname || "image"), path.extname(String(req.file.originalname || "")))
            .slice(0, MAX_NAME_LENGTH) || "image";
        await pool.query(
          "INSERT INTO user_images (id, folder_id, image_url, name, uploaded_by) VALUES ($1, $2, $3, $4, $5)",
          [imageId, folder.id, imageUrl, name, userId(req.user)]
        );
        res.status(201).json({ message: "Image uploaded successfully", imageId, imageUrl });
      } catch (err) {
        console.error("Error uploading image:", err);
        res.status(500).json({ error: "Error uploading image" });
      }
    },
  ],

  deleteImage: async (req, res) => {
    const folder = await folderFor(req, res, "edit");
    if (!folder) return;
    try {
      const { rows } = await pool.query(
        "DELETE FROM user_images WHERE id = $1 AND folder_id = $2 RETURNING image_url, folder_id",
        [String(req.params.imageId), folder.id]
      );
      if (!rows.length) return res.status(404).json({ error: "Image not found in this folder" });
      const file = fileOf(rows[0]);
      if (file) await fsPromises.unlink(file).catch(() => {});
      res.status(200).json({ message: "Image deleted successfully" });
    } catch (err) {
      console.error("Error deleting image:", err);
      res.status(500).json({ error: "Error deleting image" });
    }
  },

  renameFolder: async (req, res) => {
    const folder = await folderFor(req, res, "manage");
    if (!folder) return;
    const { name, error } = cleanName(req.body?.folderName);
    if (error) return res.status(400).json({ error });
    try {
      await pool.query("UPDATE folders SET name = $1 WHERE id = $2", [name, folder.id]);
      res.status(200).json({ message: "Folder renamed successfully" });
    } catch (err) {
      console.error("Error renaming folder:", err);
      res.status(500).json({ error: "Error renaming folder" });
    }
  },

  deleteFolder: async (req, res) => {
    const folder = await folderFor(req, res, "manage");
    if (!folder) return;
    try {
      const { rows } = await pool.query("SELECT image_url, folder_id FROM user_images WHERE folder_id = $1", [folder.id]);
      await pool.query("DELETE FROM folders WHERE id = $1", [folder.id]); // images and shares go with it
      for (const row of rows) {
        const file = fileOf(row);
        if (file) await fsPromises.unlink(file).catch(() => {});
      }
      await fsPromises.rmdir(path.join(UPLOADS_ROOT, folder.id)).catch(() => {}); // only if now empty
      res.status(200).json({ message: "Folder deleted successfully" });
    } catch (err) {
      console.error("Error deleting folder:", err);
      res.status(500).json({ error: "Error deleting folder" });
    }
  },

  // Replace an image's picture in place, under the same URL, so posters using it pick it up.
  refreshImage: [
    receiveFile,
    async (req, res) => {
      const folder = await folderFor(req, res, "edit");
      if (!folder) return;
      if (!req.file) return res.status(400).json({ error: "Choose an image to upload." });
      try {
        const { rows } = await pool.query(
          "SELECT image_url, folder_id FROM user_images WHERE id = $1 AND folder_id = $2",
          [String(req.params.imageId), folder.id]
        );
        if (!rows.length) return res.status(404).json({ error: "Image not found" });
        const target = fileOf(rows[0]);
        if (!target) return res.status(400).json({ error: "Image file path is invalid." });
        const ext = await imageExtension(req.file.buffer);
        if (!ext) return res.status(400).json({ error: "Only JPG, PNG, WebP and GIF images are allowed." });
        const current = path.extname(target).toLowerCase().replace(".jpeg", ".jpg");
        if (current !== ext) {
          return res.status(400).json({ error: `Replace with the same type of image (${current.slice(1).toUpperCase()}).` });
        }
        await fsPromises.mkdir(path.dirname(target), { recursive: true });
        await fsPromises.writeFile(`${target}.upload`, req.file.buffer);
        await fsPromises.rename(`${target}.upload`, target);
        res.status(200).json({ message: "Image replaced successfully", imageUrl: rows[0].image_url });
      } catch (err) {
        console.error("Error in refreshImage:", err);
        res.status(500).json({ error: "Error replacing image" });
      }
    },
  ],

  // Public: posters and pages show these pictures by id.
  getImageData: async (req, res) => {
    const { quality, format, thumb } = req.query;
    try {
      const { rows } = await pool.query("SELECT image_url, folder_id FROM user_images WHERE id = $1", [
        String(req.params.imageId),
      ]);
      if (!rows.length) return res.status(404).json({ error: "Image not found in database" });
      const imagePath = fileOf(rows[0]);
      if (!imagePath || !fs.existsSync(imagePath)) {
        return res.status(404).json({ error: "Image file not found on disk" });
      }

      let image = sharp(imagePath);
      const metadata = await image.metadata();
      const originalFormat = path.extname(imagePath).slice(1);
      let outputFormat = String(format || originalFormat || "jpeg").toLowerCase();
      if (!VALID_FORMATS.includes(outputFormat)) outputFormat = "jpeg";

      const parsedQuality = parseInt(quality, 10);
      const hasQuality = !isNaN(parsedQuality) && parsedQuality > 0 && parsedQuality <= 100;

      if (typeof thumb === "string") {
        const thumbType = thumb.toLowerCase();
        const widths = { small: 100, medium: 300, large: 600 };
        if (widths[thumbType]) {
          image = image.resize({ width: widths[thumbType] });
        } else if (thumbType.startsWith("custom:")) {
          const m = thumbType.match(/^custom:(\d{1,4})x(\d{1,4})$/);
          if (m) {
            const width = parseInt(m[1], 10);
            const height = parseInt(m[2], 10);
            if (width > 0 && height > 0) image = image.resize(width, height);
          }
        }
      } else if (outputFormat === "png" && hasQuality) {
        const scale = parsedQuality / 100;
        image = image.resize(
          Math.max(1, Math.round((metadata.width || 1000) * scale)),
          Math.max(1, Math.round((metadata.height || 1000) * scale))
        );
      }

      switch (outputFormat) {
        case "jpeg":
        case "jpg":
          image = image.jpeg({ quality: hasQuality ? parsedQuality : 80 });
          break;
        case "webp":
          image = image.webp({ quality: hasQuality ? parsedQuality : 80 });
          break;
        case "png":
          image = image.png();
          break;
        case "gif":
          image = image.gif();
          break;
        case "bmp":
          image = image.jpeg({ quality: 80 }); // sharp can't write BMP
          outputFormat = "jpeg";
          break;
      }

      res.set("Content-Type", MIME_TYPES[outputFormat]);
      image.pipe(res);
    } catch (err) {
      console.error("Error processing image:", err);
      res.status(500).json({ error: "Failed to process image" });
    }
  },
};

module.exports = userImgController;
