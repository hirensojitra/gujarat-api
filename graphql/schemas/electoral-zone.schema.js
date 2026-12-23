const { gql } = require('apollo-server-express');

const typeDefs = gql`
  type ElectoralZone {
    id: ID!
    delimitation_set_id: ID!
    organization_id: ID!
    name: String!
    zone_type: String!
    parent_zone_id: ID
    parent_zone: ElectoralZone
    child_zones: [ElectoralZone]
    seat_count: Int!
    max_seat_index: Int
    order_index: Int
    villages: [Village]
    is_active: Boolean!
    is_deleted: Boolean!
    created_by: String
    updated_by: String
    created_at: String
    updated_at: String
  }

  type ZoneVillageAssignment {
    id: ID!
    electoral_zone_id: ID!
    village_id: ID!
    delimitation_set_id: ID!
    village: Village
  }

  extend type Query {
    getElectoralZones(delimitation_set_id: ID!): [ElectoralZone]
    getElectoralZone(id: ID!): ElectoralZone
    getUnassignedVillages(delimitation_set_id: ID!, taluka_id: ID!): [Village]
  }

  extend type Mutation {
    createElectoralZone(
      delimitation_set_id: ID!
      organization_id: ID!
      name: String!
      zone_type: String!
      parent_zone_id: ID
      seat_count: Int
      max_seat_index: Int
      order_index: Int
    ): ElectoralZone

    updateElectoralZone(
      id: ID!
      name: String
      seat_count: Int
      max_seat_index: Int
      order_index: Int
      is_active: Boolean
    ): ElectoralZone

    deleteElectoralZone(id: ID!): Boolean

    assignVillagesToZone(
      electoral_zone_id: ID!
      village_ids: [ID!]!
      delimitation_set_id: ID!
    ): [ZoneVillageAssignment]

    removeVillageFromZone(
      electoral_zone_id: ID!
      village_id: ID!
      delimitation_set_id: ID!
    ): Boolean
  }
`;

module.exports = { typeDefs };
