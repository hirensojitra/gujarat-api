// Two-step sign-in (authenticator app) and the sign-in log.
const { gql } = require("apollo-server-express");

const typeDefs = gql`
  type TwoStepStatus {
    "False when the server can't store two-step settings yet."
    available: Boolean!
    enabled: Boolean!
    recoveryCodesLeft: Int!
    "True when this account must turn it on to use admin tools."
    requiredForYou: Boolean!
  }

  type TwoStepSetup {
    "The key to type in by hand, if the QR code can't be scanned."
    secret: String!
    otpauthUrl: String!
    "A QR code image (data: URL) for the authenticator app."
    qrDataUrl: String!
  }

  type RecoveryCodes {
    "Shown once: each code signs in one time, instead of an app code."
    recoveryCodes: [String!]!
  }

  type SignInEntry {
    id: ID!
    user_id: String
    email: String
    login_id: String
    at: String!
    "password, google, reset, two-step"
    method: String!
    "success, wrong-password, locked, two-step-needed, wrong-code"
    outcome: String!
    device: String
    ip: String
  }

  extend type Query {
    twoStepStatus: TwoStepStatus!
    "Your own recent sign-ins."
    mySignIns(limit: Int): [SignInEntry!]!
    "Owner only: recent sign-ins of every account (or one, with userId)."
    allSignIns(limit: Int, userId: String): [SignInEntry!]!
  }

  extend type Mutation {
    "Second step of signing in: the challenge from the first step and a code."
    completeTwoStepSignIn(challenge: String!, code: String!): AuthPayload!
    "Start turning on two-step sign-in: gives the key and QR code."
    startTwoStepSetup: TwoStepSetup!
    "Finish turning it on with a code from the app. Signs out other devices."
    confirmTwoStepSetup(code: String!): RecoveryCodes!
    "New recovery codes (the old ones stop working). Needs a current code."
    newRecoveryCodes(code: String!): RecoveryCodes!
    "Turn two-step sign-in off. Needs a current code or a recovery code."
    disableTwoStep(code: String!): Boolean!
  }
`;

module.exports = { typeDefs };
