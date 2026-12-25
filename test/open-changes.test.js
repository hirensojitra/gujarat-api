// Every change (GraphQL mutation, REST write) must refuse a visitor who is not
// signed in, unless it is listed here as public on purpose. Nothing reaches a
// database: `pg` is replaced by a stub.
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const Module = require("module");

process.env.JWT_SECRET = "test-only-secret-that-is-long-enough";
const load = Module._load;
Module._load = function (request, ...rest) {
  // The database, and packages with compiled parts that CI does not build.
  if (/database(\/index)?$/.test(request)) {
    const query = async () => ({ rows: [], rowCount: 0 });
    return { query, connect: async () => ({ query, release() {} }) };
  }
  if (["canvas", "sharp", "bcrypt"].includes(request)) return {};
  return load.call(this, request, ...rest);
};

const PUBLIC_MUTATIONS = [
  // Signing in, registering, passwords and codes
  "login", "signOut", "googleAuth", "completeTwoStepSignIn", "register", "verifyEmailOtp",
  "resendEmailOtp", "requestPasswordReset", "resetPasswordByOtp",
  // Poster forms and privacy requests from the public pages
  "saveTrackData", "requestTrackOptOut", "requestDataDeletion",
];
const REFUSED = /sign in|signed in|unauthori[sz]ed|not allowed|access denied|authentication required|login required|role required/i;

const dir = path.join(__dirname, "../graphql/resolvers");
for (const file of fs.readdirSync(dir)) {
  const { resolvers } = require(path.join(dir, file));
  for (const [name, resolve] of Object.entries((resolvers && resolvers.Mutation) || {})) {
    if (PUBLIC_MUTATIONS.includes(name)) continue;
    test(`${name} refuses a visitor who is not signed in`, async () => {
      const req = { headers: {}, method: "POST", ip: "127.0.0.1" };
      await assert.rejects(
        async () => resolve({}, { input: {}, id: "1", ids: ["1"] }, { req, res: {}, user: null }, {}),
        (err) => REFUSED.test(err.message) || assert.fail(`${name}: ${err.message}`)
      );
    });
  }
}

test("a Viewer cannot change lists that need a higher role", () => {
  const { onlyRoles, ADMINS, OWNER } = require("../graphql/controllers/only-roles");
  const run = (roles, role) => onlyRoles(roles, { go: () => "done" }).go({}, {}, { user: { role } });
  assert.throws(() => run(ADMINS, "VIEWER"), /does not allow/);
  assert.throws(() => run(OWNER, "ADMINISTRATOR"), /does not allow/);
  assert.equal(run(ADMINS, "ADMINISTRATOR"), "done");
  assert.equal(run(OWNER, "OWNER"), "done");
});

// REST: the only writes open to everyone are the poster counters.
const PUBLIC_REST = ["/funnel/:id"];
const routes = path.join(__dirname, "../routes");
for (const file of fs.readdirSync(routes)) {
  test(`REST writes in ${file} need a session`, () => {
    const router = require(path.join(routes, file));
    let sessionNeeded = false;
    for (const layer of router.stack) {
      if (!layer.route) {
        if (layer.name === "requireUser" || layer.name === "requireAdmin") sessionNeeded = true;
        continue;
      }
      const write = ["post", "put", "patch", "delete"].some((m) => layer.route.methods[m]);
      if (!write || sessionNeeded || PUBLIC_REST.includes(layer.route.path)) continue;
      const names = layer.route.stack.map((l) => l.name);
      assert.ok(
        names.some((n) => ["requireAdmin", "requireUser", "authenticateToken"].includes(n)),
        `${file} ${layer.route.path} is open`
      );
    }
  });
}
