const pool = require("../database/index");
const { HOME_STATE, stateIdFor } = require("../graphql/controllers/states");
const districtController = {
  getAll: async (req, res) => {
    try {
      // Poster forms read this. Without ?state=XX: Gujarat's districts. (to_jsonb:
      // state and names are read only if those columns are there already.)
      const state = await stateIdFor(req.query.state || HOME_STATE).catch(() => null);
      const { rows } = await pool.query(
        `SELECT d.id, d.name, d.gu_name, 0 AS is_deleted, to_jsonb(d)->'names' AS names
           FROM districts d
          WHERE NOT COALESCE(d.is_deleted, FALSE)
            AND ($1::int IS NULL OR (to_jsonb(d)->>'state_id')::int = $1)
          ORDER BY d.name ASC`,
        [state]
      );
      res.json(rows);
    } catch (error) {
      console.error("Error retrieving districts:", error);
      res.status(500).json({
        status: "error",
        message: "Districts not found",
      });
    }
  },
  getDeletedAll: async (req, res) => {
    try {
      const sql = "SELECT * FROM district WHERE is_deleted = $1";
      const result = await pool.query(sql, [1]);
      res.json(result.rows);
    } catch (error) {
      res.json({
        status: "error",
        message: "Districts not found",
      });
    }
  },
  getById: async (req, res) => {
    try {
      const { id } = req.params;
      const sql = "SELECT * FROM district WHERE id = $1 AND is_deleted = 0";
      const result = await pool.query(sql, [id]);
      res.json(result.rows[0] || {});
    } catch (error) {
      console.log(error);
      res.json({
        status: "error",
      });
    }
  },
  create: async (req, res) => {
    try {
      const { name, gu_name, is_deleted } = req.body;
      const sql =
        "INSERT INTO district (name, gu_name, is_deleted) VALUES ($1, $2, $3) RETURNING *";
      const result = await pool.query(sql, [name, gu_name, is_deleted ? 1 : 0]);
      res.json({
        data: result.rows,
      });
    } catch (error) {
      console.log(error);
      res.json({
        status: "error",
      });
    }
  },
  update: async (req, res) => {
    try {
      const { name, gu_name, is_deleted } = req.body;
      const { id } = req.params;
      const sql =
        "UPDATE district SET name = $1, gu_name = $2, is_deleted = $3 WHERE id = $4 AND is_deleted = 0";
      const result = await pool.query(sql, [
        name,
        gu_name,
        is_deleted ? 1 : 0,
        id,
      ]);
      res.json({
        success: true,
        data: result.rows,
      });
    } catch (error) {
      console.log(error);
      res.json({
        success: false,
        message: "Data : " + req.body,
      });
    }
  },
  delete: async (req, res) => {
    try {
      const { id } = req.params;
      const sql = "UPDATE district SET is_deleted = 1 WHERE id = $1";
      const result = await pool.query(sql, [id]);
      res.json({
        data: result.rows,
      });
    } catch (error) {
      console.log(error);
      res.json({
        status: "error",
      });
    }
  },
  restore: async (req, res) => {
    try {
      const { id } = req.params;
      console.log(id);
      const sql = "UPDATE district SET is_deleted = 0 WHERE id = $1";
      const result = await pool.query(sql, [id]);
      res.json({
        data: result.rows,
      });
    } catch (error) {
      console.log(error);
      res.json({
        status: "error",
      });
    }
  },
  deletedLength: async (req, res) => {
    try {
      const sql =
        "SELECT COUNT(*) AS deletedDistrictsCount FROM district WHERE is_deleted = 1";
      const result = await pool.query(sql);
      res.json({
        deletedDistrictCount: result.rows[0].deleteddistrictscount,
      });
    } catch (error) {
      console.log(error);
      res.json({
        status: "error",
      });
    }
  },
};

module.exports = districtController;
