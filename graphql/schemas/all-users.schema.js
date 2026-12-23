const { gql } = require("apollo-server-express");

const typeDefs = gql`
  type UserListItem {
    id: ID!
    firstname: String
    middlename: String
    lastname: String
    fullname: String
    username: String
    email: String!
    email_verified: Boolean
    mobile: String
    role_id: ID
    role_code: String
    role_name: String
    created_at: String
  }

  type UserListResponse {
    users: [UserListItem!]!
    pagination: UserPagination!
  }

  type UserPagination {
    currentPage: Int!
    totalPages: Int!
    totalUsers: Int!
  }

  extend type Query {
    getUsers(
      page: Int
      limit: Int
      search: String
      sortBy: String
      order: String
    ): UserListResponse!
  }
`;

module.exports = { typeDefs };
