const fs = require("fs");
const path = require("path");
const { finished } = require("stream/promises");

const THUMB_DIR = path.join(__dirname, "../../uploads/thumb");
const IMAGE_EXTS = [".jpg", ".jpeg", ".png", ".webp"];

/** A post id safe to use in a file name: letters, digits, "-" and "_" only. */
function checkPostId(postId) {
  if (typeof postId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(postId)) {
    throw new Error("Invalid post id");
  }
}

/** True when name is a thumbnail of this post, e.g. "abc123.jpg" (never a path). */
function isThumbOf(postId, name) {
  return (
    typeof name === "string" &&
    path.basename(name) === name &&
    IMAGE_EXTS.includes(path.extname(name).toLowerCase()) &&
    path.basename(name, path.extname(name)) === postId
  );
}

// Helper: ensure directory exists
async function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    await fs.promises.mkdir(dir, { recursive: true });
  }
}

// Store a single upload
async function storeFile(postId, file) {
  checkPostId(postId);
  const { createReadStream, filename: originalName } = await file;
  const ext = path.extname(originalName || "").toLowerCase();
  if (!IMAGE_EXTS.includes(ext)) {
    throw new Error("Thumbnail must be a .jpg, .png or .webp image");
  }
  const uniqueName = `${postId}${ext}`;
  const uploadDir = path.join(__dirname, "../../uploads/thumb");
  const filePath = path.join(uploadDir, uniqueName);
  const tmpPath = path.join(uploadDir, `${postId}.tmp${ext}`);

  await ensureDir(uploadDir);

  // Write to a .tmp.jpg first to avoid Windows file-lock conflicts
  const stream = createReadStream();
  const out = fs.createWriteStream(tmpPath, { flags: "w" });
  stream.pipe(out);
  await finished(out);

  // Rename .tmp.jpg → .jpg (replaces existing, avoids Windows read-lock)
  await fs.promises.rename(tmpPath, filePath).catch(err => {
    console.error(`Rename failed:`, err);
    // Continue even if rename fails, since the file was written to .tmp.jpg
  });

  return {
    filename: uniqueName,
    path: `/thumb/${uniqueName}`,
  };
}

module.exports = {
  // List all thumbnails for a post
  listPostThumbs: async (postId) => {
    checkPostId(postId);
    const dir = THUMB_DIR;
    await ensureDir(dir);
    return fs
      .readdirSync(dir)
      .filter((f) => isThumbOf(postId, f))
      .map((f) => ({ filename: f, path: `/thumb/${f}` }));
  },

  // Upload multiple thumbnails
  bulkUploadPostThumbs: async (postId, uploads) => {
    const results = [];
    for (const upload of uploads) {
      const saved = await storeFile(postId, upload);
      results.push(saved);
    }
    return results;
  },

  // Delete thumbnails by filename
  deletePostThumbs: async (postId, filenames) => {
    checkPostId(postId);
    const dir = THUMB_DIR;
    const deleted = [];
    for (const name of filenames) {
      const filePath = path.join(dir, name);
      if (isThumbOf(postId, name) && fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
        deleted.push(name);
      }
    }
    return deleted;
  },

  // Update (replace) existing thumbnails
  bulkUpdatePostThumbs: async (postId, updates) => {
    const results = [];
    checkPostId(postId);
    for (const { filename, file } of updates) {
      const dir = THUMB_DIR;
      const oldPath = path.join(dir, filename);
      if (isThumbOf(postId, filename) && fs.existsSync(oldPath)) {
        fs.unlinkSync(oldPath);
      }
      const saved = await storeFile(postId, file);
      results.push(saved);
    }
    return results;
  },
};
