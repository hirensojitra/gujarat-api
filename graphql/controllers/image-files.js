// Where an image's file is on disk: one rule for the Image Manager (GraphQL)
// and the picture routes (/img/uploads, /user-img/uploads).
//
// Two kinds of stored URL:
//   /uploads/<folder>/<file>   newer uploads: the file is exactly there, and
//                              stays there when the image moves to another folder
//   /uploads/<file>            older uploads: the file is in uploads/<folder_id>/
//
// Moving an older image would lose that folder, so moveImages first rewrites
// its URL to the newer kind (pinnedUrlSql).
const path = require("path");

const UPLOADS_ROOT = path.resolve(__dirname, "../../uploads");
const DIR_PATTERN = /^[A-Za-z0-9]{1,32}$/;
const FILE_PATTERN = /^[A-Za-z0-9._-]{1,200}$/;

/** Absolute path of the image's file, or null when the stored URL is not a safe uploads path. */
function fileOfImage(row) {
  const url = String((row && row.image_url) || "");
  const m = url.match(/^\/?uploads\/(?:([^/]+)\/)?([^/]+)$/);
  if (!m) return null;
  const dir = m[1] || String(row.folder_id || "");
  const file = m[2];
  if (!DIR_PATTERN.test(dir) || !FILE_PATTERN.test(file) || file.startsWith(".")) return null;
  const abs = path.resolve(UPLOADS_ROOT, dir, file);
  return abs.startsWith(UPLOADS_ROOT + path.sep) ? abs : null;
}

/** SQL for the image's URL with its folder written in (same as before for newer URLs). */
const pinnedUrlSql = `CASE WHEN image_url ~ '^/uploads/[^/]+$'
                           THEN '/uploads/' || folder_id || '/' || substring(image_url from 10)
                           ELSE image_url END`;

module.exports = { UPLOADS_ROOT, fileOfImage, pinnedUrlSql };
