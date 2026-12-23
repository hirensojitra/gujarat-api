const imgController = require("../controllers/img.controller");
const { AuthenticationError } = require("apollo-server-express");

// Signed in is all a resolver checks; what a user may do with a given folder
// (view / edit / manage) is decided per folder in controllers/folder-access.js.
const requireUser = (context) => {
  if (!context.user) throw new AuthenticationError("Authentication required");
  return context.user;
};

const resolvers = {
  Query: {
    getFolders: (_, args, context) => imgController.getFoldersGraphQL(_, args, requireUser(context)),

    getImagesInFolder: (_, args, context) =>
      imgController.getImagesInFolderGraphQL(_, args, requireUser(context)),

    getImageUrl: (_, { imageId }, context) => imgController.getImageUrlGraphQL(imageId, requireUser(context)),

    getFolderShares: (_, args, context) => imgController.getFolderSharesGraphQL(_, args, requireUser(context)),

    getInitialFolderData: async (_, { folderLimit, imageLimit }, context) => {
      const user = requireUser(context);
      const folderData = await imgController.getFoldersGraphQL(_, { page: 1, limit: folderLimit }, user);
      const first = folderData.folders[0];
      const folderImages = first
        ? await imgController.getImagesInFolderGraphQL(
            _,
            { folderId: first.id, page: 1, limit: imageLimit, sort: "DESC" },
            user
          )
        : { images: [], total: 0 };
      return { folders: folderData, folderImages };
    },
  },

  Mutation: {
    createFolder: (_, args, context) => imgController.createFolderGraphQL(_, args, requireUser(context)),
    deleteFolder: (_, args, context) => imgController.deleteFolderGraphQL(_, args, requireUser(context)),
    renameFolder: (_, args, context) => imgController.renameFolderGraphQL(_, args, requireUser(context)),
    shareFolder: (_, args, context) => imgController.shareFolderGraphQL(_, args, requireUser(context)),
    unshareFolder: (_, args, context) => imgController.unshareFolderGraphQL(_, args, requireUser(context)),

    uploadImage: (_, args, context) => imgController.uploadImageGraphQL(_, args, requireUser(context)),
    renameImage: (_, args, context) => imgController.renameImageGraphQL(_, args, requireUser(context)),
    moveImages: (_, args, context) => imgController.moveImagesGraphQL(_, args, requireUser(context)),
    deleteImages: (_, args, context) => imgController.deleteImagesGraphQL(_, args, requireUser(context)),
    deleteImage: (_, args, context) => imgController.deleteImageGraphQL(_, args, requireUser(context)),
    refreshImage: (_, args, context) => imgController.refreshImageGraphQL(_, args, requireUser(context)),
  },
};

module.exports = { resolvers };
