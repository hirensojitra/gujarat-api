const { gql } = require('apollo-server-express');

const typeDefs = gql`
  type Candidate {
    id: ID!
    full_name: String!
    electoral_roll_name: String
    mobile_number: String!
    party_id: ID
    political_party: PoliticalParty
    seat_name: String
    organization_id: ID
    organization: Organization
    election_id: ID
    election: Election
    electoral_zone_id: ID
    electoral_zone: ElectoralZone
    seat_index: Int
    img_front: String
    img_left: String
    img_right: String
    is_active: Boolean
    evm_index: Int
    image_sets: [CandidateImageSet]
    created_at: String
    updated_at: String
  }

  extend type Query {
    getCandidates(organization_id: ID, is_active: Boolean, election_id: ID): [Candidate]
    getCandidate(id: ID!): Candidate
    getLegacyCandidates: [Candidate]
  }

  extend type Mutation {
    createCandidate(
      full_name: String!
      electoral_roll_name: String
      mobile_number: String!
      party_id: ID
      seat_name: String
      organization_id: ID
      election_id: ID
      electoral_zone_id: ID
      seat_index: Int
      is_active: Boolean
      evm_index: Int
    ): Candidate

    updateCandidate(
      id: ID!
      full_name: String
      electoral_roll_name: String
      mobile_number: String
      party_id: ID
      seat_name: String
      organization_id: ID
      election_id: ID
      electoral_zone_id: ID
      seat_index: Int
      is_active: Boolean
      evm_index: Int
    ): Candidate

    uploadCandidateImage(
      candidate_id: ID!
      angle: String!
      image: Upload!
    ): Candidate

    deleteCandidate(id: ID!): Boolean

    migrateCandidateToZone(
      candidate_id: ID!
      election_id: ID!
      electoral_zone_id: ID!
      seat_index: Int
    ): Candidate
  }
`;

module.exports = { typeDefs };

