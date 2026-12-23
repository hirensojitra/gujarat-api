const pool = require("../../database");

const resolvers = {
  Query: {
    async getUsers(_, { page = 1, limit = 10, search = "", sortBy = "created_at", order = "desc" }, { user }) {
      // Only OWNER or ADMINISTRATOR can list users
      if (!user) {
        throw new Error("Authentication required.");
      }
      const allowedRoles = ["OWNER", "ADMINISTRATOR"];
      if (!allowedRoles.includes(user.role)) {
        throw new Error("Unauthorized. Owner or Administrator access required.");
      }

      const offset = (page - 1) * limit;
      const searchQuery = `%${search.toLowerCase()}%`;

      // Whitelist of sortable columns
      const validSortColumns = ["id", "email", "username", "firstname", "lastname", "created_at"];
      const sortColumn = validSortColumns.includes(sortBy) ? sortBy : "created_at";
      const validOrder = order.toLowerCase() === "asc" ? "ASC" : "DESC";

      // Query users_info joined with user_emails, user_usernames, and roles
      const usersSQL = `
        SELECT
          ui.id,
          ui.firstname,
          ui.middlename,
          ui.lastname,
          TRIM(COALESCE(ui.firstname, '') || ' ' || COALESCE(ui.lastname, '')) AS fullname,
          uu.username,
          ue.email,
          ue.is_verified AS email_verified,
          ui.number AS mobile,
          ui.role_id,
          r.code AS role_code,
          r.name AS role_name,
          ui.created_at
        FROM users_info ui
        LEFT JOIN user_emails ue ON ue.user_id = ui.id AND ue.is_primary = TRUE
        LEFT JOIN user_usernames uu ON uu.user_id = ui.id AND uu.status = 'active'
        LEFT JOIN roles r ON ui.role_id = r.id
        WHERE
          LOWER(COALESCE(uu.username, '')) LIKE $1
          OR LOWER(COALESCE(ue.email, '')) LIKE $1
          OR LOWER(COALESCE(ui.firstname, '')) LIKE $1
          OR LOWER(COALESCE(ui.lastname, '')) LIKE $1
        ORDER BY ${sortColumn} ${validOrder}
        LIMIT $2 OFFSET $3
      `;

      const countSQL = `
        SELECT COUNT(*) FROM users_info ui
        LEFT JOIN user_emails ue ON ue.user_id = ui.id AND ue.is_primary = TRUE
        LEFT JOIN user_usernames uu ON uu.user_id = ui.id AND uu.status = 'active'
        WHERE
          LOWER(COALESCE(uu.username, '')) LIKE $1
          OR LOWER(COALESCE(ue.email, '')) LIKE $1
          OR LOWER(COALESCE(ui.firstname, '')) LIKE $1
          OR LOWER(COALESCE(ui.lastname, '')) LIKE $1
      `;

      const [usersResult, countResult] = await Promise.all([
        pool.query(usersSQL, [searchQuery, limit, offset]),
        pool.query(countSQL, [searchQuery]),
      ]);

      const totalUsers = parseInt(countResult.rows[0].count, 10);

      return {
        users: usersResult.rows.map((u) => ({
          ...u,
          fullname: u.fullname && u.fullname.trim() ? u.fullname.trim() : "User",
        })),
        pagination: {
          currentPage: page,
          totalPages: Math.ceil(totalUsers / limit),
          totalUsers,
        },
      };
    },
  },
};

module.exports = { resolvers };
