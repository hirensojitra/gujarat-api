// graphql/resolvers/post-thumb.resolvers.js
const { AuthenticationError, ForbiddenError } = require("apollo-server-express");
const thumbCtrl = require("../controllers/post-thumb.controller");

/** Thumbnails are changed only by a signed-in Administrator or Owner. */
function ensureAdmin(context) {
  if (!context.user) throw new AuthenticationError("Login required");
  if (!["ADMINISTRATOR", "OWNER"].includes(context.user.role)) {
    throw new ForbiddenError("Not permitted");
  }
}

const resolvers = {
  Query: {
    getPostThumbs: async (_parent, { postId }) => thumbCtrl.listPostThumbs(postId),
  },

  Mutation: {
    uploadPostThumbs: async (_parent, { postId, thumbnails }, context) => {
      ensureAdmin(context);
      return thumbCtrl.bulkUploadPostThumbs(postId, thumbnails);
    },

    // Returns the file names actually deleted.
    deletePostThumbs: async (_parent, { postId, filenames }, context) => {
      ensureAdmin(context);
      return thumbCtrl.deletePostThumbs(postId, filenames);
    },

    // updates is [{ filename, file: Upload }, …]; returns the new files.
    updatePostThumbs: async (_parent, { postId, updates }, context) => {
      ensureAdmin(context);
      return thumbCtrl.bulkUpdatePostThumbs(postId, updates);
    },
  },
};

module.exports = { resolvers };
