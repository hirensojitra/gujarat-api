// account.schema.js: the signed-in user's own account (My Account screens)
const { gql } = require("apollo-server-express");

const typeDefs = gql`
  type AccountInfo {
    user: UserPublicInfo!
    role_name: String
    has_password: Boolean!
    has_photo: Boolean!
  }

  type UsernameCheck {
    available: Boolean!
    "Why it can't be used, in plain words (null when available)."
    reason: String
  }

  extend type Query {
    myAccount: AccountInfo!
    usernameAvailable(username: String!): UsernameCheck!
  }

  extend type Mutation {
    "Leave currentPassword out only when the account has no password yet (Google sign-up)."
    changePassword(currentPassword: String, newPassword: String!): AuthPayload!
    setUsername(username: String!): UserPublicInfo!
    "Signs out every other device; returns a new token for this one."
    signOutOtherDevices: AuthPayload!
  }
`;

module.exports = { typeDefs };
