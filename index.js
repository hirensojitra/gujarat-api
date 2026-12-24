require("dotenv").config();
const express = require("express");
const cors = require("cors");
const bodyParser = require("body-parser");
const { ApolloServer, gql } = require("apollo-server-express");
const { graphqlUploadExpress, GraphQLUpload } = require("graphql-upload");
const jwt = require("jsonwebtoken");
const pool = require("./database");

const app = express();
const JWT_SECRET = process.env.JWT_SECRET;

// ─── Visitor addresses and request ceiling ──────────────────────────────────
// The web server in front of the API runs on this machine: trust the visitor
// address it reports (X-Forwarded-For). Change with TRUST_PROXY if that moves.
app.set("trust proxy", process.env.TRUST_PROXY || "loopback");

// ─── Security headers ───────────────────────────────────────────────────────
// No-sniff, no framing, strict referrer, HSTS and no "X-Powered-By". The API
// sends data and images only, so no content policy here (it would break the
// Apollo test page). Images may be shown on other sites (shared posters).
const helmet = require("helmet");
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: "cross-origin" },
    referrerPolicy: { policy: "strict-origin-when-cross-origin" },
  })
);

// ─── Signing key check ──────────────────────────────────────────────────────
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  console.warn(
    "JWT_SECRET is missing or shorter than 32 characters. Sign-in tokens are only as safe as this key: " +
      "set a long random one (see deploy/README.md, 'Changing the signing key')."
  );
}
const limiter = require("./graphql/controllers/attempt-limiter");
const { describe: describeClient } = require("./graphql/controllers/client-ip");
const sessionToken = require("./graphql/controllers/session-token");
const twoStep = require("./graphql/controllers/two-step");
// Lets sign-in code set the HttpOnly session cookie on the current response.
app.use(sessionToken.sessionContext);

// ─── CORS CONFIG ────────────────────────────────────────────────────────────
const allowedOrigins = require("./graphql/controllers/allowed-origins");
const corsOptions = {
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      callback(new Error(`CORS policy: Origin ${origin} not allowed`));
    }
  },
  credentials: true,
};

app.use(cors(corsOptions));
// Request ceiling per visitor (after CORS, so a blocked browser sees the message).
app.use((req, res, next) => {
  if (req.method === "OPTIONS" || limiter.requestFromIp(req)) return next();
  res.set("Retry-After", "60");
  return res.status(429).json({ error: "Too many requests. Please wait a minute and try again." });
});
// What the server sees for your request: open it in a browser to check that
// per-visitor limits are on. Shows only your own address.
app.get("/api/v1/client-check", (req, res) => res.json(describeClient(req)));

// Content-policy reports from www.postnew.in (report-only for now). Each
// distinct problem is logged once per run, so the log stays readable:
//   journalctl -u <api service> | grep "CSP would block"
const cspSeen = new Set();
app.post(
  "/api/v1/csp-report",
  express.json({ type: ["application/csp-report", "application/reports+json", "application/json"], limit: "20kb" }),
  (req, res) => {
    const list = Array.isArray(req.body) ? req.body.map((r) => r && r.body) : [req.body && req.body["csp-report"]];
    for (const r of list) {
      if (!r) continue;
      const directive = String(r["effective-directive"] || r.effectiveDirective || r["violated-directive"] || "").slice(0, 60);
      const blocked = String(r["blocked-uri"] || r.blockedURL || "").replace(/^(https?:\/\/[^/]+).*/, "$1").slice(0, 120);
      const page = String(r["document-uri"] || r.documentURL || "").replace(/[?#].*/, "").slice(0, 120);
      const key = directive + " " + blocked;
      if (cspSeen.has(key) || cspSeen.size > 500) continue;
      cspSeen.add(key);
      console.warn(`CSP would block: ${directive} ${blocked || "(inline)"} on ${page}`);
    }
    res.status(204).end();
  }
);
app.use(express.urlencoded({ extended: false }));
app.use(bodyParser.json());
app.options("/graphql", cors(corsOptions));

// ─── GraphQL Middleware ───────────────────────────────────────────────────
const graphqlUploadMiddleware = graphqlUploadExpress({
  maxFileSize: 10_000_000,
  maxFiles: 10,
});
app.use("/graphql", graphqlUploadMiddleware);

const getUserWithRoleById = async (userId) => {
  const sql = `
    SELECT ui.id as userid, r.code as role, ui.token_version
    FROM users_info ui
    JOIN roles r ON ui.role_id = r.id
    WHERE ui.id = $1
    LIMIT 1;
  `;
  const result = await pool.query(sql, [userId]);
  return result.rows[0]; // returns { userid, role }
};
// ─── Serve uploaded files ───────────────────────────────────────────────────
const path = require('path');
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// ─── REST ENDPOINTS ─────────────────────────────────────────────────────────
app.use("/api/v1/posts", require("./routes/posts.router"));
app.use("/api/v1/post-detail", require("./routes/post-detail.router"));
app.use("/api/v1/election-post-detail", require("./routes/election-post-detail.router"));
app.use("/api/v1/auth", require("./routes/auth.router"));
app.use("/api/v1/district", require("./routes/district.router"));
app.use("/api/v1/taluka", require("./routes/taluka.router"));
app.use("/api/v1/village", require("./routes/village.router"));
app.use("/api/v1/images", require("./routes/images.router"));
app.use("/api/v1/thumb-images", require("./routes/thumb-images.router"));
app.use("/api/v1/img", require("./routes/img.router"));
app.use("/api/v1/user-img", require("./routes/user-img.router"));
app.use("/api/v1", require("./routes/token.router"));

// ─── GraphQL root types ─────────────────────────────────────────────────────
const rootTypeDefs = gql`
  scalar Upload
  type Query
  type Mutation
`;

// ─── GraphQL Schemas & Resolvers ────────────────────────────────────────────
const {
  typeDefs: districtTypeDefs,
} = require("./graphql/schemas/district.schema");
const {
  resolvers: districtResolvers,
} = require("./graphql/resolvers/district.resolvers");
const { typeDefs: talukaTypeDefs } = require("./graphql/schemas/taluka.schema");
const {
  resolvers: talukaResolvers,
} = require("./graphql/resolvers/taluka.resolvers");
const {
  typeDefs: villageTypeDefs,
} = require("./graphql/schemas/village.schema");
const {
  resolvers: villageResolvers,
} = require("./graphql/resolvers/village.resolvers");
const {
  typeDefs: registerTypeDefs,
} = require("./graphql/schemas/register.schema");
const {
  resolvers: registerResolvers,
} = require("./graphql/resolvers/register.resolvers");
const { typeDefs: loginTypeDefs } = require("./graphql/schemas/login.schema");
const {
  resolvers: loginResolvers,
} = require("./graphql/resolvers/login.resolvers");
const {
  typeDefs: userUpdateTypeDefs,
} = require("./graphql/schemas/update-user.schema");
const {
  resolvers: userUpdateResolvers,
} = require("./graphql/resolvers/update-user.resolvers");
const {
  typeDefs: languageTypeDefs,
} = require("./graphql/schemas/language.schema");
const {
  resolvers: languageResolvers,
} = require("./graphql/resolvers/language.resolvers");
const { typeDefs: roleTypeDefs } = require("./graphql/schemas/role.schema");
const {
  resolvers: roleResolvers,
} = require("./graphql/resolvers/role.resolvers");
const {
  typeDefs: postDetailTypeDefs,
} = require("./graphql/schemas/post-detail.schema");
const {
  resolvers: postDetailResolvers,
} = require("./graphql/resolvers/post-detail.resolvers");
const {
  typeDefs: postCategoriesTypeDefs,
} = require("./graphql/schemas/post-category.schema");
const {
  resolvers: postCategoriesResolvers,
} = require("./graphql/resolvers/post-category.resolvers");
const {
  typeDefs: postSubCategoriesTypeDefs,
} = require("./graphql/schemas/post-subcategory.schema");
const {
  resolvers: postSubCategoriesResolvers,
} = require("./graphql/resolvers/post-subcategory.resolvers");
const { typeDefs: imgTypeDefs } = require("./graphql/schemas/img.schema");
const {
  resolvers: imgResolvers,
} = require("./graphql/resolvers/img.resolvers");
const {
  typeDefs: postThumbTypeDefs,
} = require("./graphql/schemas/post-thumb.schema");
const {
  resolvers: postThumbResolvers,
} = require("./graphql/resolvers/post-thumb.resolvers");
const {
  typeDefs: resetPasswordTypeDefs,
} = require("./graphql/schemas/reset-password.schema");
const {
  resolvers: resetPasswordResolvers,
} = require("./graphql/resolvers/reset-password.resolvers");
const {
  typeDefs: treackTypeDefs,
} = require("./graphql/schemas/track.schema");
const {
  resolvers: treackResolvers,
} = require("./graphql/resolvers/track.resolvers");
const { typeDefs: candidateTypeDefs } = require("./graphql/schemas/candidate.schema");
const { resolvers: candidateResolvers } = require("./graphql/resolvers/candidate.resolvers");
const { typeDefs: politicalPartyTypeDefs } = require("./graphql/schemas/political-party.schema");
const { resolvers: politicalPartyResolvers } = require("./graphql/resolvers/political-party.resolvers");
const { typeDefs: cityTypeDefs } = require("./graphql/schemas/city.schema");
const { resolvers: cityResolvers } = require("./graphql/resolvers/city.resolvers");
const { typeDefs: organizationTypeDefs } = require("./graphql/schemas/organization.schema");
const { resolvers: organizationResolvers } = require("./graphql/resolvers/organization.resolvers");
const { typeDefs: orgPosterTemplateTypeDefs } = require("./graphql/schemas/org-poster-template.schema");
const { resolvers: orgPosterTemplateResolvers } = require("./graphql/resolvers/org-poster-template.resolvers");
const { typeDefs: electionPostDetailTypeDefs } = require("./graphql/schemas/election-post-detail.schema");
const { resolvers: electionPostDetailResolvers } = require("./graphql/resolvers/election-post-detail.resolvers");
const { typeDefs: imageSetTypeDefs } = require("./graphql/schemas/image-set.schema");
const { resolvers: imageSetResolvers } = require("./graphql/resolvers/image-set.resolvers");
const { typeDefs: allUsersTypeDefs } = require("./graphql/schemas/all-users.schema");
const { resolvers: allUsersResolvers } = require("./graphql/resolvers/all-users.resolvers");
const { typeDefs: delimitationSetTypeDefs } = require("./graphql/schemas/delimitation-set.schema");
const { resolvers: delimitationSetResolvers } = require("./graphql/resolvers/delimitation-set.resolvers");
const { typeDefs: electionTypeDefs } = require("./graphql/schemas/election.schema");
const { resolvers: electionResolvers } = require("./graphql/resolvers/election.resolvers");
const { typeDefs: electoralZoneTypeDefs } = require("./graphql/schemas/electoral-zone.schema");
const { typeDefs: accountTypeDefs } = require("./graphql/schemas/account.schema");
const { resolvers: accountResolvers } = require("./graphql/resolvers/account.resolvers");
const { typeDefs: twoStepTypeDefs } = require("./graphql/schemas/two-step.schema");
const { resolvers: twoStepResolvers } = require("./graphql/resolvers/two-step.resolvers");
const { resolvers: electoralZoneResolvers } = require("./graphql/resolvers/electoral-zone.resolvers");

// ─── Start Apollo Server and attach to Express ──────────────────────────────
async function startGraphQL() {
  const server = new ApolloServer({
    typeDefs: [
      rootTypeDefs,
      districtTypeDefs,
      talukaTypeDefs,
      villageTypeDefs,
      registerTypeDefs,
      loginTypeDefs,
      userUpdateTypeDefs,
      languageTypeDefs,
      roleTypeDefs,
      postDetailTypeDefs,
      postCategoriesTypeDefs,
      postSubCategoriesTypeDefs,
      imgTypeDefs,
      postThumbTypeDefs,
      resetPasswordTypeDefs,
      treackTypeDefs,
      candidateTypeDefs,
      politicalPartyTypeDefs,
      cityTypeDefs,
      organizationTypeDefs,
      orgPosterTemplateTypeDefs,
      electionPostDetailTypeDefs,
      imageSetTypeDefs,
      allUsersTypeDefs,
      delimitationSetTypeDefs,
      electionTypeDefs,
      electoralZoneTypeDefs,
      accountTypeDefs,
      twoStepTypeDefs,
    ],
    resolvers: [
      { Upload: GraphQLUpload },
      districtResolvers,
      talukaResolvers,
      villageResolvers,
      registerResolvers,
      loginResolvers,
      userUpdateResolvers,
      languageResolvers,
      roleResolvers,
      postDetailResolvers,
      postCategoriesResolvers,
      postSubCategoriesResolvers,
      imgResolvers,
      postThumbResolvers,
      resetPasswordResolvers,
      treackResolvers,
      candidateResolvers,
      politicalPartyResolvers,
      cityResolvers,
      organizationResolvers,
      orgPosterTemplateResolvers,
      electionPostDetailResolvers,
      imageSetResolvers,
      allUsersResolvers,
      delimitationSetResolvers,
      electionResolvers,
      electoralZoneResolvers,
      accountResolvers,
      twoStepResolvers,
    ],
    // Session tokens are blanked in responses for pages that use the cookie.
    plugins: [sessionToken.stripBodyTokensPlugin],
    context: async ({ req, res }) => {
      // The session cookie (or the older Authorization header). Checks the
      // signature, expiry, "signed out everywhere" and the 30-day limit.
      const token = sessionToken.tokenFromRequest(req);
      let user = null;

      if (token) {
        try {
          const payload = await sessionToken.verifySessionToken(token);
          const row = await getUserWithRoleById(payload.user_id);
          if (row) {
            // Admin powers need a verified email address (and two-step
            // sign-in when REQUIRE_ADMIN_TWO_STEP is on): until then the
            // account counts as the lowest role.
            const isAdminRole = row.role === "OWNER" || row.role === "ADMINISTRATOR";
            const blocked =
              !payload.email_verified ||
              (isAdminRole && (await twoStep.adminNeedsTwoStep(payload.user_id)));
            user = {
              userid: row.userid,
              role: blocked ? "VIEWER" : row.role,
              email_verified: payload.email_verified,
            };
          }
        } catch (err) {
          if (err.name !== "SessionError") console.warn("Session check failed:", err.message);
        }
      }

      return { req, res, user, pool };
    },
  });

  await server.start();
  server.applyMiddleware({ app, path: "/graphql", cors: false });
}

// ─── Launch server ────────────────────────────────────────────────────────────
startGraphQL()
  .then(() => {
    const PORT = process.env.PORT || 5000;
    app.listen(PORT, () => {
      console.log(`🚀 Server ready at http://localhost:${PORT}`);
      console.log(`🔮 GraphQL endpoint at http://localhost:${PORT}/graphql`);
    });
  })
  .catch((err) => {
    console.error("❌ Failed to start server:", err);
  });
