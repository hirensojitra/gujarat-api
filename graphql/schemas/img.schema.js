const { gql } = require("apollo-server-express");

const typeDefs = gql`
  scalar Upload
  scalar JSON

  enum UserRole {
    VIEWER
    OWNER
    ADMINISTRATOR
    PREMIUM_USER
  }

  type Folder {
    id: ID!
    name: String!
    created_at: String!
    "manage | edit | view: what the signed-in user may do with this folder"
    access: String
    "true when the signed-in user created the folder"
    is_mine: Boolean
    owner_name: String
    image_count: Int
    share_count: Int
  }

  type Image {
    id: ID!
    folder_id: ID!
    image_url: String!
    metadata: JSON
    "readable name; falls back to the file name"
    name: String
    created_at: String
  }

  type FolderShare {
    user_id: ID!
    name: String
    email: String
    "view | edit"
    permission: String!
    created_at: String
  }

  type FolderResult {
    folders: [Folder]!
    total: Int!
  }

  type ImageResult {
    images: [Image!]!
    total: Int!
  }

  type RefreshImageResponse {
    id: ID!
    imageUrl: String!
    message: String!
  }

  type getInitialFolderDataResponse {
    folders: FolderResult!
    folderImages: ImageResult!
  }

  type Query {
    "scope: all (default) | mine | shared"
    getFolders(
      page: Int
      limit: Int
      search: String
      sortBy: String
      order: String
      scope: String
    ): FolderResult!

    "sortBy: created_at (default) | name; search matches image name or file path"
    getImagesInFolder(
      folderId: ID!
      page: Int
      limit: Int
      search: String
      sort: String
      sortBy: String
    ): ImageResult!

    getImageUrl(imageId: ID!): String!

    getFolderShares(folderId: ID!): [FolderShare!]!

    getInitialFolderData(folderLimit: Int!, imageLimit: Int!): getInitialFolderDataResponse!
  }

  type Mutation {
    createFolder(name: String!): Folder!
    deleteFolder(folderId: ID!): Boolean!
    renameFolder(folderId: ID!, name: String!): Boolean!
    "permission: view | edit"
    shareFolder(folderId: ID!, email: String!, permission: String!): [FolderShare!]!
    unshareFolder(folderId: ID!, userId: ID!): [FolderShare!]!

    uploadImage(folderId: ID!, image: Upload!, metadata: String, name: String): Image!
    renameImage(imageId: ID!, name: String!): Image!
    "returns how many images were moved"
    moveImages(imageIds: [ID!]!, targetFolderId: ID!): Int!
    "returns how many images were deleted"
    deleteImages(imageIds: [ID!]!): Int!
    deleteImage(folderId: ID!, imageId: ID!): Boolean!
    refreshImage(folderId: ID!, imageId: ID!, image: Upload!): RefreshImageResponse!
  }
`;

module.exports = { typeDefs };
