const { gql } = require('apollo-server-express');

const typeDefs = gql`
  scalar JSON

  type KeySet {
    id: ID!
    img_id: String!
    keys_array: JSON!
  }

  type ValueSet {
    id: ID!
    key_set_id: ID!
    value_data: JSON!
    timestamp: String!
    contact_id: ID
    "Who filled in this form, read from its answers."
    name: String
    village: String
    mobile: String
    "This person asked not to be contacted."
    opted_out: Boolean!
  }

  input FormDataInput {
    imgParam: String!
    formData: JSON!
    "The visitor ticked the box agreeing that their details may be saved."
    consent: Boolean
  }

  type TrackSaveResponse {
    message: String!
  }

  type TrackedPosterStats {
    img_id: String!
    title: String
    total_downloads: Int!
    unique_contacts: Int!
    latest_download: String
    "Forms in the last 7 days, today included (India time)."
    last_7_days: Int!
    "Forms in the 7 days before those."
    previous_7_days: Int!
    "on (collecting forms), off (tracking switched off), deleted or gone"
    state: String!
  }

  "One person who filled in a tracked poster, found by mobile number."
  type TrackContact {
    id: ID!
    mobile: String!
    name: String
    village: String
    "new, contacted, interested, supporter or not_interested"
    status: String!
    tags: [String!]!
    assigned_to: ID
    assigned_name: String
    consent_at: String
    "When someone should get back to this person (ISO), or null."
    follow_up_at: String
    opted_out: Boolean!
    opted_out_at: String
    "visitor (asked on the opt-out page) or admin"
    opt_out_source: String
    first_seen: String
    last_seen: String
    submissions: Int!
    posters: Int!
    created_at: String
    updated_at: String
  }

  type TrackContactPage {
    items: [TrackContact!]!
    total: Int!
    page: Int!
    limit: Int!
  }

  type TrackSubmission {
    id: ID!
    img_id: String!
    title: String
    contact_id: ID
    timestamp: String
    values: JSON
  }

  type TrackSubmissionPage {
    items: [TrackSubmission!]!
    total: Int!
    page: Int!
    limit: Int!
  }

  type TrackContactNote {
    id: ID!
    contact_id: ID!
    body: String!
    created_by: ID
    author_name: String
    created_at: String
  }

  type TrackContactDetail {
    contact: TrackContact!
    submissions: [TrackSubmission!]!
    notes: [TrackContactNote!]!
  }

  type TrackAssignee {
    id: ID!
    name: String!
  }

  input TrackContactFilter {
    "Matches name, mobile or village."
    search: String
    status: String
    tag: String
    "Only people who filled in this poster."
    posterId: String
    village: String
    "Only people with a submission on or after this date (ISO)."
    from: String
    "Only people with a submission on or before this date (ISO)."
    to: String
    assignedTo: ID
    "true: only people who opted out; false: hide them. Leave out for both."
    optedOut: Boolean
    "due (today or earlier), upcoming, set, or none"
    followUp: String
  }

  input TrackContactUpdate {
    name: String
    village: String
    status: String
    tags: [String!]
    "A user id; an empty string clears it."
    assigned_to: ID
    "ISO date or time; an empty string clears it."
    follow_up_at: String
  }

  "A change made to many contacts at once."
  input TrackBulkUpdate {
    status: String
    addTags: [String!]
    removeTags: [String!]
    "A user id; an empty string clears it."
    assigned_to: ID
  }

  type TrackDayCount {
    "yyyy-mm-dd, India time"
    day: String!
    submissions: Int!
    new_people: Int!
  }

  type TrackPosterCount {
    img_id: String!
    title: String
    submissions: Int!
    people: Int!
  }

  type TrackLabelCount {
    label: String!
    count: Int!
  }

  type TrackInsights {
    from: String!
    to: String!
    submissions: Int!
    "Different people who filled in a form in the period."
    people: Int!
    "Of those, people seen for the first time in the period."
    new_people: Int!
    "Of those, people who had filled in a form before the period."
    returning_people: Int!
    days: [TrackDayCount!]!
    top_posters: [TrackPosterCount!]!
    top_villages: [TrackLabelCount!]!
    "Everyone's status now (not limited to the period)."
    statuses: [TrackLabelCount!]!
    follow_ups_due: Int!
  }

  "A set of Contacts filters saved under a name, shared by all admins."
  type TrackSavedView {
    id: ID!
    name: String!
    "The Contacts page's address query, e.g. status=supporter&tag=Volunteer"
    query: String!
    created_by: ID
    author_name: String
    created_at: String
  }

  type TrackAuditEntry {
    id: ID!
    at: String!
    user_id: ID
    user_name: String
    action: String!
    summary: String!
  }

  type TrackAuditPage {
    items: [TrackAuditEntry!]!
    total: Int!
  }

  type TrackCleanupCount {
    cutoff: String
    forms: Int!
    people: Int!
  }

  type TrackLeftovers {
    tracking_off: Int!
    tracking_off_posters: Int!
    poster_gone: Int!
    poster_gone_posters: Int!
  }

  type TrackPrivacy {
    "Months forms are kept; null keeps them until deleted by hand."
    retention_months: Int
    "What the current setting would remove today."
    retention: TrackCleanupCount
    leftovers: TrackLeftovers!
    opted_out: Int!
    opted_out_by_visitor: Int!
    consent_unknown: Int!
    "True for the Owner, who alone can remove data in bulk."
    can_manage: Boolean!
  }

  type DataDeletionRequest {
    id: ID!
    mobile: String
    email: String
    requested_at: String!
    "Days left of the 30 promised on the data deletion page; negative when late."
    days_left: Int!
    "The person with this mobile number in the contacts, if any."
    contact: DataDeletionContact
    "The account with this email, if any."
    account: DataDeletionAccount
  }

  type DataDeletionContact {
    id: ID!
    name: String
    village: String
    forms: Int!
  }

  type DataDeletionAccount {
    id: ID!
    name: String
    pictures: Int!
    "Why this account can't be deleted now; null when it can."
    blocked: String
  }

  type DataDeletionResult {
    forms: Int!
    contact: Boolean!
    account: Boolean!
  }

  type TrackOptOutResult {
    message: String!
  }

  type Query {
    trackAuditLog(page: Int, limit: Int, action: String): TrackAuditPage!
    trackPrivacy: TrackPrivacy!
    dataDeletionRequests: [DataDeletionRequest!]!
    dataDeletionOpenCount: Int!
    trackRetentionPreview(months: Int!): TrackCleanupCount!
    getTrackData(imgParam: String!): [ValueSet]
    getAllTrackedPosters: [TrackedPosterStats]
    trackSubmissions(imgParam: String!, search: String, from: String, to: String, page: Int, limit: Int): TrackSubmissionPage!
    trackContacts(filter: TrackContactFilter, page: Int, limit: Int, sortBy: String, order: String): TrackContactPage!
    trackContact(id: ID!): TrackContactDetail!
    trackContactTags: [String!]!
    trackAssignees: [TrackAssignee!]!
    "How many follow-ups are due today or earlier."
    trackFollowUpsDue: Int!
    "Counts for the dashboard. Dates are days (yyyy-mm-dd, India time); the default is the last 30 days."
    trackInsights(from: String, to: String, posterId: String): TrackInsights!
    "Every contact matching the filters (up to 10,000), for export."
    trackContactsExport(filter: TrackContactFilter, sortBy: String, order: String): [TrackContact!]!
    trackSavedViews: [TrackSavedView!]!
  }

  type Mutation {
    "Public: stop a number from being contacted."
    requestTrackOptOut(mobile: String!): TrackOptOutResult!
    "Public: ask for the data of a mobile number, or the account of an email, to be deleted."
    requestDataDeletion(mobile: String, email: String): TrackOptOutResult!
    "Deletes the contact and the account the request names. Accounts: Owner only."
    approveDataDeletion(id: ID!): DataDeletionResult!
    rejectDataDeletion(id: ID!): Boolean!
    setTrackContactOptOut(id: ID!, optedOut: Boolean!): TrackContact!
    "Records an export or printout made in the browser."
    logTrackExport(imgParam: String!, kind: String!, rows: Int!): Boolean!
    "Owner only. null keeps forms until deleted by hand."
    setTrackRetention(months: Int): Int
    runTrackRetention: TrackCleanupCount!
    purgeTrackLeftovers(includeDeletedPosters: Boolean): TrackCleanupCount!
    saveTrackData(input: FormDataInput!): TrackSaveResponse
    deleteTrackData(imgParam: String!): TrackSaveResponse
    updateTrackContact(id: ID!, input: TrackContactUpdate!): TrackContact!
    addTrackContactNote(contactId: ID!, body: String!): TrackContactNote!
    deleteTrackContactNote(id: ID!): Boolean!
    deleteTrackSubmission(id: ID!): Boolean!
    "Removes the person and every submission they made."
    deleteTrackContact(id: ID!): Boolean!
    "Changes up to 500 contacts at once; returns how many changed."
    bulkUpdateTrackContacts(ids: [ID!]!, input: TrackBulkUpdate!): Int!
    saveTrackView(name: String!, query: String!): TrackSavedView!
    deleteTrackView(id: ID!): Boolean!
  }
`;

module.exports = { typeDefs };
