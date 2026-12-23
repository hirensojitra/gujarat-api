const { gql } = require('apollo-server-express');

const typeDefs = gql`
  type DelimitationSet {
    id: ID!
    organization_id: ID!
    organization: Organization
    version_name: String!
    status: String!
    effective_year: Int
    created_by: String
    updated_by: String
    is_deleted: Boolean!
    electoral_zones: [ElectoralZone]
    zone_count: Int
    created_at: String
    updated_at: String
  }

  extend type Query {
    getDelimitationSets(organization_id: ID!): [DelimitationSet]
    getDelimitationSet(id: ID!): DelimitationSet
  }

  extend type Mutation {
    createDelimitationSet(
      organization_id: ID!
      version_name: String!
      effective_year: Int
    ): DelimitationSet

    updateDelimitationSet(
      id: ID!
      version_name: String
      status: String
      effective_year: Int
    ): DelimitationSet

    deleteDelimitationSet(id: ID!): Boolean

    cloneDelimitationSet(
      source_id: ID!
      new_version_name: String!
    ): DelimitationSet
  }
`;

module.exports = { typeDefs };
