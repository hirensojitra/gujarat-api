const { gql } = require('apollo-server-express');

const typeDefs = gql`
  type Election {
    id: ID!
    name: String!
    year: Int!
    organization_id: ID!
    organization: Organization
    delimitation_set_id: ID!
    delimitation_set: DelimitationSet
    is_active: Boolean!
    is_deleted: Boolean!
    candidate_count: Int
    created_by: String
    updated_by: String
    created_at: String
    updated_at: String
  }

  extend type Query {
    getElections(organization_id: ID): [Election]
    getElection(id: ID!): Election
  }

  extend type Mutation {
    createElection(
      name: String!
      year: Int!
      organization_id: ID!
      delimitation_set_id: ID!
    ): Election

    updateElection(
      id: ID!
      name: String
      year: Int
      delimitation_set_id: ID
      is_active: Boolean
    ): Election

    deleteElection(id: ID!): Boolean
  }
`;

module.exports = { typeDefs };
