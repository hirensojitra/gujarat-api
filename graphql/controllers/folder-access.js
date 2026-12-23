// Folder access rules for the Image Manager.
//
// Levels, lowest to highest:
//   view    see the folder and its images, copy links
//   edit    view + upload, rename, move and delete images
//   manage  edit + rename/delete the folder and share it with others
//
// Who gets what:
//   - role OWNER                    -> manage on every folder
//   - the user who created a folder -> manage on that folder
//   - a user the folder is shared with -> 'view' or 'edit', as shared
//   - everyone else                 -> no access (the folder looks like it doesn't exist)
const pool = require("../../database");

const LEVELS = { view: 1, edit: 2, manage: 3 };

const userId = (user) => user?.userid;
const isOwnerRole = (user) => user?.role === "OWNER";
const isViewerRole = (user) => !user?.role || user.role === "VIEWER";

/** Access level of `user` on one folder: 'manage' | 'edit' | 'view' | null. */
async function getFolderAccess(folderId, user, db = pool) {
  if (!user || !folderId) return { folder: null, level: null };
  const { rows } = await db.query(
    `SELECT f.*, fs.permission AS shared_permission
       FROM folders f
       LEFT JOIN folder_shares fs ON fs.folder_id = f.id AND fs.user_id = $2
      WHERE f.id = $1`,
    [folderId, userId(user)]
  );
  const folder = rows[0];
  if (!folder) return { folder: null, level: null };
  if (isOwnerRole(user) || folder.user_id === userId(user)) return { folder, level: "manage" };
  return { folder, level: folder.shared_permission || null };
}

/** Throws unless `user` has at least `needed` on the folder; returns the folder row. */
async function requireFolderAccess(folderId, user, needed, db = pool) {
  if (!user) throw new Error("Authentication required.");
  const { folder, level } = await getFolderAccess(folderId, user, db);
  // A folder you can't see is reported as missing, so its existence isn't leaked.
  if (!folder || !level) throw new Error("Folder not found.");
  if (LEVELS[level] < LEVELS[needed]) {
    const what = { view: "view", edit: "change images in", manage: "manage" }[needed];
    throw new Error(`You don't have permission to ${what} this folder.`);
  }
  return folder;
}

const hasLevel = (level, needed) => !!level && LEVELS[level] >= LEVELS[needed];

module.exports = {
  LEVELS,
  userId,
  isOwnerRole,
  isViewerRole,
  getFolderAccess,
  requireFolderAccess,
  hasLevel,
};
