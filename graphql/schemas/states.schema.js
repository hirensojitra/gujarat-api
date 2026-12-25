const { gql } = require("apollo-server-express");

const typeDefs = gql`
  type State {
    id: ID!
    "Two letters, e.g. GJ"
    code: String!
    name: String!
    "Its name by language code, e.g. { gu, hi }"
    names: JSON!
    "English first, then the state's own languages, then Hindi"
    languages: [Language!]!
    "Whether visitors can choose it"
    is_active: Boolean!
    district_count: Int!
    city_count: Int!
  }

  input StateInput {
    code: String!
    name: String!
    names: JSON
    "The state's own languages; English and Hindi are always added"
    languages: [String!]!
    is_active: Boolean
  }

  enum PlaceKind {
    district
    taluka
    village
    city
  }

  type Place {
    id: ID!
    name: String!
    "By language code, without English"
    names: JSON!
    is_metro: Boolean
  }

  type PlacePage {
    items: [Place!]!
    "How many match the search"
    total: Int!
    active_count: Int!
    deleted_count: Int!
  }

  input PlaceInput {
    "Leave out to add a new place"
    id: ID
    name: String!
    names: JSON
    is_metro: Boolean
  }

  extend type Query {
    "Visitors get the states that are on; admins get all."
    states: [State!]!
    "Admins. parent_id is the state of a district or city, the district of a taluka, the taluka of a village."
    places(
      kind: PlaceKind!
      parent_id: ID!
      deleted: Boolean
      search: String
      sortBy: String
      sortOrder: String
      page: Int
      limit: Int
    ): PlacePage!
  }

  extend type Mutation {
    createState(input: StateInput!): State!
    updateState(id: ID!, input: StateInput!): State!
    "Only a state without districts and cities"
    deleteState(id: ID!): Boolean!
    savePlaces(kind: PlaceKind!, parent_id: ID!, places: [PlaceInput!]!): [Place!]!
    "Talukas to another district, villages to another taluka, within the same state"
    movePlaces(kind: PlaceKind!, ids: [ID!]!, parent_id: ID!): Int!
    "Returns how many changed"
    setPlacesDeleted(kind: PlaceKind!, ids: [ID!]!, deleted: Boolean!): Int!
  }
`;

module.exports = { typeDefs };
