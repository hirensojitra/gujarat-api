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
const fs = require("fs");

// A single path part: no slashes, no "..", not hidden, no control characters.
const safePart = (part) =>
  typeof part === "string" && part.length > 0 && part.length <= 255 &&
  !/[\\/\x00-\x1f]/.test(part) && !part.startsWith(".");

function inside(dir, file) {
  if (!safePart(dir) || !safePart(file)) return null;
  const abs = path.resolve(UPLOADS_ROOT, dir, file);
  return abs.startsWith(UPLOADS_ROOT + path.sep) ? abs : null;
}

/**
 * Absolute path of the image's file, or null when nothing safe is possible.
 * Tries the place the stored URL names, then uploads/<folder_id>/<file name>
 * (where older code always looked), and returns the first that exists; if
 * neither exists yet, the first candidate (where a replacement is written).
 */
function fileOfImage(row) {
  const url = String((row && row.image_url) || "").split(/[?#]/)[0];
  const parts = url.replace(/^.*?\/?uploads\//, "").split("/");
  if (!/(^|\/)uploads\//.test(url) || parts.length === 0) return null;
  const file = parts[parts.length - 1];
  const candidates = [];
  if (parts.length === 2) candidates.push(inside(parts[0], file));
  candidates.push(inside(String((row && row.folder_id) || ""), file));
  const usable = candidates.filter(Boolean);
  return usable.find((c) => fs.existsSync(c)) || usable[0] || null;
}

/** SQL for the image's URL with its folder written in (same as before for newer URLs). */
const pinnedUrlSql = `CASE WHEN image_url ~ '^/uploads/[^/]+$'
                           THEN '/uploads/' || folder_id || '/' || substring(image_url from 10)
                           ELSE image_url END`;

module.exports = { UPLOADS_ROOT, fileOfImage, pinnedUrlSql };
