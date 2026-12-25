const { GraphQLUpload } = require("graphql-upload");
const { GraphQLScalarType, Kind } = require("graphql");
const jwt = require("jsonwebtoken");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const pool = require("../../database");
const { soundsLike } = require("../controllers/loose-search");
const { HOME_STATE, ensurePosterStates, stateIdFor } = require("../controllers/states");
const { verifyRequest, verifyRequestVerified } = require("../controllers/session-token");

const JWT_SECRET = process.env.JWT_SECRET;

/**
 * Load the subcategory and category of every post in one query, instead of
 * two queries per post. The PostDetails resolvers below use what this sets.
 */
async function attachCategories(posts) {
  const list = (posts || []).filter(Boolean);
  const subcategoryOf = (p) => parseInt(p.subcategoryId || p.subcategory_id, 10);
  const ids = [...new Set(list.map(subcategoryOf).filter((n) => !isNaN(n)))];
  let byId = new Map();
  if (ids.length) {
    const { rows } = await pool.query(
      `SELECT sc.id, row_to_json(sc) AS subcategory, row_to_json(c) AS category
         FROM poster_subcategories sc
         LEFT JOIN poster_categories c ON c.id = sc.category_id
        WHERE sc.id = ANY($1::int[])`,
      [ids]
    );
    byId = new Map(rows.map((r) => [r.id, r]));
  }
  for (const post of list) {
    const found = byId.get(subcategoryOf(post));
    post._subcategory = found ? found.subcategory : null;
    post._category = found ? found.category : null;
  }
  return posts;
}

// Custom JSON scalar for JSONB support
const JSONScalar = new GraphQLScalarType({
  name: "JSON",
  description: "Arbitrary JSON scalar for JSONB",
  parseValue: (value) => value,
  serialize: (value) => value,
  parseLiteral(ast) {
    function parseLiteral(innerAst) {
      switch (innerAst.kind) {
        case Kind.STRING:
        case Kind.BOOLEAN:
          return innerAst.value;
        case Kind.INT:
        case Kind.FLOAT:
          return parseFloat(innerAst.value);
        case Kind.OBJECT: {
          const value = {};
          innerAst.fields.forEach((field) => {
            value[field.name.value] = parseLiteral(field.value);
          });
          return value;
        }
        case Kind.LIST:
          return innerAst.values.map(parseLiteral);
        default:
          return null;
      }
    }
    return parseLiteral(ast);
  },
});

/** Helper: ensure the request is from an ADMIN user */
async function ensureAdmin(req) {
  const payload = await verifyRequestVerified(req);
  const { rows } = await pool.query(
    `SELECT r.code
       FROM users_info ui
       JOIN roles r ON ui.role_id = r.id
      WHERE ui.id = $1`,
    [payload.user_id]
  );
  if (!rows.length || (rows[0].code !== "ADMINISTRATOR" && rows[0].code !== "OWNER")) {
    throw new Error("Not authorized: Administrator or Owner role required");
  }
  await require("../controllers/two-step").assertAdminTwoStep(payload.user_id);
}

/** A post id that is safe to use in a file name (no slashes, dots or spaces). */
function isSafeId(id) {
  return typeof id === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(id);
}

/** True for a signed-in Administrator or Owner; false for anyone else (never throws). */
async function isAdmin(req) {
  try {
    await ensureAdmin(req);
    return true;
  } catch {
    return false;
  }
}

/** Build dynamic WHERE clauses for list queries */
function buildFilters({ search, published, info_show, subcategoryId, categoryId, deleted = false, alsoIds = [], forState = null, stateId }) {
  // Search the title or the post code; % and _ typed by the user are matched literally.
  const term = String(search || "").trim().toLowerCase().replace(/[\\%_]/g, (c) => "\\" + c);
  const clauses = [deleted ? "deleted = true" : "deleted = false", "(LOWER(title) LIKE $1 OR LOWER(id) LIKE $1 OR id = ANY($2))"];
  const params = [`%${term}%`, alsoIds];
  let idx = 3;
  if (published !== undefined) {
    clauses.push(`published = $${idx++}`);
    params.push(Boolean(published));
  }
  if (info_show !== undefined) {
    clauses.push(`info_show = $${idx++}`);
    params.push(Boolean(info_show));
  }
  if (subcategoryId !== undefined && subcategoryId !== null && subcategoryId !== "") {
    clauses.push(`subcategory_id = $${idx++}`);
    params.push(parseInt(subcategoryId, 10));
  }
  if (categoryId === "none") {
    // Posts without a category: no subcategory, or one that no longer exists.
    clauses.push(
      `(subcategory_id IS NULL OR NOT EXISTS (SELECT 1 FROM poster_subcategories sc WHERE sc.id = post_details.subcategory_id))`
    );
  } else if (categoryId !== undefined && categoryId !== null && categoryId !== "") {
    clauses.push(
      `subcategory_id IN (SELECT sc.id FROM poster_subcategories sc WHERE sc.category_id = $${idx++})`
    );
    params.push(parseInt(categoryId, 10));
  }
  if (forState) {
    clauses.push(`(state_id IS NULL OR state_id = $${idx++})`);
    params.push(forState);
  }
  if (stateId === "all") {
    clauses.push("state_id IS NULL");
  } else if (stateId) {
    clauses.push(`state_id = $${idx++}`);
    params.push(parseInt(stateId, 10));
  }
  return { where: clauses.join(" AND "), params, nextIndex: idx };
}

/** The id of a visitor's state. null (no filter) if none was named or posters have no states yet. */
async function visitorState(code) {
  if (!code) return null;
  try {
    await ensurePosterStates();
    return await stateIdFor(code, { onlyActive: true });
  } catch {
    return null;
  }
}

/** The state chosen for a poster: an id, or null for all states. */
async function posterState(value) {
  await ensurePosterStates();
  if (value === null || value === "") return null;
  if (!/^\d{1,9}$/.test(value)) throw new Error("State not found.");
  const { rows } = await pool.query("SELECT id FROM states WHERE id = $1", [Number(value)]);
  if (!rows.length) throw new Error("State not found.");
  return rows[0].id;
}

/** Listed posts whose title, text or category sounds like the search. */
async function idsLike(search) {
  const { rows } = await pool.query(
    `SELECT p.id, p.title, p.info, sc.name AS sub, c.name AS cat
       FROM post_details p
       LEFT JOIN poster_subcategories sc ON sc.id = p.subcategory_id
       LEFT JOIN poster_categories c ON c.id = sc.category_id
      WHERE p.deleted = false AND p.published = true`
  );
  return soundsLike(search, rows.map((r) => ({ id: r.id, texts: [r.title, r.info, r.sub, r.cat] })));
}

/**
 * Columns to read for a post list. A post's design (data) is large, so it is
 * read only when the request asks for it (or the request is too complex to tell).
 */
function listColumns(info, hasStates) {
  try {
    const posts = info.fieldNodes[0].selectionSet.selections.find(
      (s) => s.kind === "Field" && s.name.value === "posts"
    );
    if (!posts) return "id";
    const sel = posts.selectionSet.selections;
    if (sel.some((s) => s.kind !== "Field")) return "*";
    const names = new Set(sel.map((s) => s.name.value));
    if (names.has("data") || names.has("apiData")) return "*";
    return (hasStates && names.has("state_id") ? "state_id, " : "") + "id, deleted, h, w, title, backgroundurl, info, download_counter, info_show, created_at, updated_at, deleted_at, created_by, published, track, subcategory_id, priority_start_date, priority_end_date, priority_weight";
  } catch {
    return "*";
  }
}

/** Whether posters have states. If the database could not be set up, lists still work, without them. */
const posterStatesReady = () => ensurePosterStates().then(() => true, () => false);

const resolvers = {
  JSON: JSONScalar,
  Upload: GraphQLUpload,

  PostDetails: {
    async subcategory(post, _, { pool }) {
      if ("_subcategory" in post) return post._subcategory; // already loaded
      const subcategoryIdStr = post.subcategoryId || post.subcategory_id;
      if (!subcategoryIdStr) return null;
      const subcategoryId = parseInt(subcategoryIdStr, 10);
      if (isNaN(subcategoryId)) {
        return null;
      }
      const { rows } = await pool.query(
        "SELECT * FROM poster_subcategories WHERE id = $1",
        [subcategoryId]
      );
      return rows[0];
    },
    async category(post, _, { pool }) {
      if ("_category" in post) return post._category; // already loaded
      const subcategoryIdStr = post.subcategoryId || post.subcategory_id;
      if (!subcategoryIdStr) return null;
      const subcategoryId = parseInt(subcategoryIdStr, 10);
      if (isNaN(subcategoryId)) {
        return null;
      }
      const { rows } = await pool.query(
        `SELECT c.* FROM poster_categories c
      JOIN poster_subcategories sc ON c.id = sc.category_id
      WHERE sc.id = $1
    `,
        [subcategoryId]
      );
      return rows[0];
    },
  },

  Query: {
    async getAllPosts(
      _,
      {
        page = 1,
        limit = 12,
        search = "",
        sortBy = "created_at",
        order = "desc",
        published,
        info_show,
        subcategory_id,
        category_id,
        loose = false,
        state,
        state_id,
      },
      { req },
      info
    ) {
      // Drafts are only listed for an Administrator or Owner.
      if (published !== true && !(await isAdmin(req))) published = true;
      page = Math.max(1, parseInt(page, 10) || 1);
      limit = Math.min(100, Math.max(1, parseInt(limit, 10) || 12));
      const offset = (page - 1) * limit;
      const validOrder = order.toLowerCase() === "desc" ? "DESC" : "ASC";
      const validSortColumns = ["id", "title", "created_at", "download_counter"];
      const sortColumn = validSortColumns.includes(sortBy)
        ? sortBy
        : "created_at";

      const hasStates = await posterStatesReady();
      const { where, params, nextIndex } = buildFilters({
        search,
        published,
        info_show,
        subcategoryId: subcategory_id,
        categoryId: category_id,
        alsoIds: loose && search.trim() ? await idsLike(search.slice(0, 100)) : [],
        forState: await visitorState(state),
        stateId: hasStates ? state_id : undefined,
      });
      const listSql = `
        SELECT ${listColumns(info, hasStates)} FROM post_details
        WHERE ${where}
        ORDER BY ${sortColumn} ${validOrder}, id
        LIMIT $${nextIndex} OFFSET $${nextIndex + 1};
      `;
      const listParams = [...params, limit, offset];
      const { rows: posts } = await pool.query(listSql, listParams);

      const countSql = `
        SELECT COUNT(*) AS count FROM post_details
        WHERE ${where};
      `;
      const { rows: cntRows } = await pool.query(countSql, params);
      const total = parseInt(cntRows[0].count, 10);

      await attachCategories(posts);
      return {
        posts,
        pagination: {
          currentPage: page,
          totalPages: Math.ceil(total / limit),
          totalPosts: total,
        },
      };
    },

    /** Categories that hold posters visitors can see, for the filter buttons. */
    async getPosterCategories(_, { state }) {
      const forState = await visitorState(state);
      const { rows } = await pool.query(
        `SELECT c.id, c.name, COUNT(*)::int AS count
           FROM post_details p
           JOIN poster_subcategories sc ON sc.id = p.subcategory_id
           JOIN poster_categories c ON c.id = sc.category_id
          WHERE p.deleted = false AND p.published = true AND p.info_show = true
            ${forState ? "AND (p.state_id IS NULL OR p.state_id = $1)" : ""}
          GROUP BY c.id, c.name
          ORDER BY count DESC, c.id`,
        forState ? [forState] : []
      );
      return rows;
    },

    async getPostById(_, { id }) {
      // The post with its subcategory and category, in one query.
      const { rows } = await pool.query(
        `SELECT p.*, p.subcategory_id AS "subcategoryId",
                row_to_json(sc) AS "_subcategory", row_to_json(c) AS "_category"
           FROM post_details p
           LEFT JOIN poster_subcategories sc ON sc.id::text = p.subcategory_id::text
           LEFT JOIN poster_categories c ON c.id = sc.category_id
          WHERE p.id = $1`,
        [id]
      );
      return rows[0];
    },

    async getAllSoftDeletedPosts(
      _,
      {
        page = 1,
        limit = 12,
        search = "",
        sortBy = "deleted_at",
        order = "desc",
      },
      { req },
      info
    ) {
      await ensureAdmin(req);
      page = Math.max(1, parseInt(page, 10) || 1);
      limit = Math.min(100, Math.max(1, parseInt(limit, 10) || 12));
      const offset = (page - 1) * limit;
      const validOrder = String(order).toLowerCase() === "asc" ? "ASC" : "DESC";
      const validSortColumns = ["deleted_at", "title", "download_counter"];
      const sortColumn = validSortColumns.includes(sortBy) ? sortBy : "deleted_at";

      const { where, params, nextIndex } = buildFilters({ search, deleted: true });
      const listSql = `
        SELECT ${listColumns(info, await posterStatesReady())} FROM post_details
        WHERE ${where}
        ORDER BY ${sortColumn} ${validOrder} NULLS LAST, id
        LIMIT $${nextIndex} OFFSET $${nextIndex + 1};
      `;
      const { rows: posts } = await pool.query(listSql, [...params, limit, offset]);

      const { rows: cnt } = await pool.query(
        `SELECT COUNT(*) AS count FROM post_details WHERE ${where}`,
        params
      );
      const total = parseInt(cnt[0].count, 10);

      await attachCategories(posts);
      return {
        posts,
        pagination: {
          currentPage: page,
          totalPages: Math.ceil(total / limit),
          totalPosts: total,
        },
      };
    },

    async getTotalPostLength() {
      const { rows } = await pool.query(
        `SELECT COUNT(*) AS count FROM post_details WHERE deleted = false`
      );
      return parseInt(rows[0].count, 10);
    },

    async getTotalDeletedPostLength() {
      const { rows } = await pool.query(
        `SELECT COUNT(*) AS count FROM post_details WHERE deleted = true`
      );
      return parseInt(rows[0].count, 10);
    },

    async getDownloadCounter(_, { id }) {
      const { rows } = await pool.query(
        `SELECT download_counter FROM post_details WHERE id = $1`,
        [id]
      );
      return rows[0]?.download_counter ?? 0;
    },

    async updateDownloadCounter(_, { id }) {
      const now = new Date().toISOString();
      const { rows } = await pool.query(
        `UPDATE post_details
            SET download_counter = COALESCE(download_counter, 0) + 1, updated_at = $1
          WHERE id = $2
          RETURNING download_counter`,
        [now, id]
      );
      return rows[0]?.download_counter ?? 0;
    },
  },

  Mutation: {
    async updatePost(_, { input }, { req }) {
      await ensureAdmin(req);

      const {
        id,
        h,
        w,
        title,
        info,
        info_show,
        backgroundurl,
        data,
        published,
        track,
        subcategory_id,
      } = input;
      // download_counter in the input is ignored: only downloads change it.

      const now = new Date().toISOString();
      const normalizedSubcategoryId = subcategory_id || null;
      // undefined: not sent. A new poster is then Gujarat's; another keeps its state.
      let stateId = input.state_id === undefined ? undefined : await posterState(input.state_id);
      if (!id && stateId === undefined) {
        await ensurePosterStates();
        stateId = await stateIdFor(HOME_STATE);
      }

      // --- Normalize JSON fields before query ---
      let normalizedData = data;
      if (data !== null && data !== undefined) {
        if (typeof data === "string") {
          try {
            normalizedData = JSON.parse(data); // make it an object
          } catch {
            throw new Error("Invalid JSON format in 'data' field");
          }
        }
      }

      if (!id) {
        // --- ADD POST ---
        // 9 random letters/digits, checked against existing posts.
        let newId;
        for (;;) {
          newId = Array.from(crypto.randomBytes(9), (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
          const { rows: taken } = await pool.query("SELECT 1 FROM post_details WHERE id = $1", [newId]);
          if (!taken.length) break;
        }
        const sql = `
      INSERT INTO post_details
        (id, deleted, h, w, title, info, info_show,
         backgroundurl, data, download_counter,
         created_at, updated_at, published, track, subcategory_id, state_id)
      VALUES
        ($1, $2, $3, $4, $5, $6, $7,
         $8, $9, $10,
         $11, $12, $13, $14, $15, $16)
      RETURNING *;
    `;
        const { rows } = await pool.query(sql, [
          newId,
          false,
          h,
          w,
          title,
          info,
          info_show,
          backgroundurl,
          normalizedData ? JSON.stringify(normalizedData) : null,
          0,
          now,
          now,
          published,
          track,
          normalizedSubcategoryId,
          stateId,
        ]);
        return rows[0];
      } else {
        // --- UPDATE POST ---
        const fields = {
          h,
          w,
          title,
          info,
          info_show,
          backgroundurl,
          data: normalizedData,
          published,
          track,
          subcategory_id: normalizedSubcategoryId,
        };

        const sets = [];
        const vals = [];
        let idx = 1;
        const jsonFields = new Set(["data"]);

        for (const [k, v] of Object.entries(fields)) {
          if (v === null || v === undefined) continue;

          if (jsonFields.has(k)) {
            vals.push(JSON.stringify(v)); // always stringify JSON fields
          } else {
            vals.push(v);
          }
          sets.push(`${k} = $${idx++}`);
        }

        // Can be null (all states), which the fields above can't be.
        if (stateId !== undefined) {
          vals.push(stateId);
          sets.push(`state_id = $${idx++}`);
        }

        if (!sets.length) {
          throw new Error("No fields provided for update");
        }

        sets.push(`updated_at = $${idx++}`);
        vals.push(now);

        vals.push(id);

        const sql = `
      UPDATE post_details
         SET ${sets.join(", ")}
       WHERE id = $${idx} AND deleted = false
      RETURNING *;
    `;

        const { rows } = await pool.query(sql, vals);
        if (!rows.length) {
          const { rows: found } = await pool.query("SELECT deleted FROM post_details WHERE id = $1", [id]);
          throw new Error(
            found.length
              ? "This post is in Deleted posts. Restore it before saving changes."
              : "This post no longer exists. Use Save as copy to keep your work."
          );
        }
        return rows[0];
      }
    },
    async softDeletePost(_, { id }, { req }) {
      await ensureAdmin(req);
      const now = new Date().toISOString();
      const { rowCount } = await pool.query(
        `UPDATE post_details
            SET deleted = true,
                published = false,
                deleted_at = $1
          WHERE id = $2 AND deleted = false`,
        [now, id]
      );
      if (!rowCount) throw new Error("Post not found or already deleted");
      return true;
    },

    async recoverPost(_, { id }, { req }) {
      await ensureAdmin(req);
      // Comes back unpublished (as a draft): it was unpublished when deleted.
      const { rowCount } = await pool.query(
        `UPDATE post_details
            SET deleted = false,
                deleted_at = NULL
          WHERE id = $1 AND deleted = true`,
        [id]
      );
      if (!rowCount) throw new Error("Post not found in deleted posts");
      return true;
    },

    async hardDeletePost(_, { id }, { req }) {
      await ensureAdmin(req);
      // Only a post already in Deleted posts can be deleted forever.
      const { rowCount } = await pool.query(
        `DELETE FROM post_details WHERE id = $1 AND deleted = true`,
        [id]
      );
      if (!rowCount) throw new Error("Post not found in deleted posts");
      // Its thumbnail goes too (tracking data is kept; it has its own delete).
      if (isSafeId(id)) {
        const thumbDir = path.join(__dirname, "../../uploads/thumb");
        for (const ext of [".jpg", ".jpeg", ".png", ".webp"]) {
          fs.promises.unlink(path.join(thumbDir, id + ext)).catch(() => {});
        }
      }
      return true;
    },
  },
};

module.exports = { resolvers };