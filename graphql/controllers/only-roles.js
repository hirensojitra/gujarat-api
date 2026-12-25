// Lets only signed-in accounts with one of `roles` run these mutations.
//
// Wraps a whole Mutation map, so a mutation added to it later is protected
// too. The role in `context.user` already counts an unverified admin as
// VIEWER: see request-user.js.
const { AuthenticationError, ForbiddenError } = require("apollo-server-express");

const ADMINS = ["OWNER", "ADMINISTRATOR"];
const OWNER = ["OWNER"];

function onlyRoles(roles, mutations) {
  return Object.fromEntries(
    Object.entries(mutations).map(([name, resolve]) => [
      name,
      (parent, args, context, info) => {
        const user = context && context.user;
        if (!user) throw new AuthenticationError("Please sign in.");
        if (!roles.includes(user.role)) {
          throw new ForbiddenError("Your role does not allow this change.");
        }
        return resolve(parent, args, context, info);
      },
    ])
  );
}

module.exports = { onlyRoles, ADMINS, OWNER };
