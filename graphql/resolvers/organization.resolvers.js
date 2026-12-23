const pool = require("../../database/index");
const { rowById, candidateImageSets } = require('../loaders');

const checkAuth = (user) => {
  if (!user || (user.role.toUpperCase() !== "ADMINISTRATOR" && user.role.toUpperCase() !== "OWNER")) {
    throw new Error("Unauthorized");
  }
};

/**
 * Auto-generate a system_name from org type + geographic IDs.
 * Uses both English name and Gujarati gu_name.
 * e.g. "Amreli (અમરેલી) તાલુકા પંચાયત"
 */
async function buildSystemName(type, district_id, taluka_id, village_id, city_id) {
  let locationLabel = '';

  if (city_id) {
    const r = await pool.query('SELECT name, gu_name FROM cities WHERE id = $1', [city_id]);
    if (r.rows[0]) locationLabel = formatLocation(r.rows[0]);
  } else if (village_id) {
    const r = await pool.query('SELECT name, gu_name FROM villages WHERE id = $1', [village_id]);
    if (r.rows[0]) locationLabel = formatLocation(r.rows[0]);
  } else if (taluka_id) {
    const r = await pool.query('SELECT name, gu_name FROM talukas WHERE id = $1', [taluka_id]);
    if (r.rows[0]) locationLabel = formatLocation(r.rows[0]);
  } else if (district_id) {
    const r = await pool.query('SELECT name, gu_name FROM districts WHERE id = $1', [district_id]);
    if (r.rows[0]) locationLabel = formatLocation(r.rows[0]);
  }

  return locationLabel ? `${locationLabel} ${type}` : type;
}

/** Use Gujarati name (gu_name) as primary, fallback to English name */
function formatLocation(row) {
  return row.gu_name || row.name || '';
}

const resolvers = {
  Organization: {
    // Batched per request (see graphql/loaders.js).
    district: (parent, _, ctx) => rowById(ctx, pool, "districts", parent.district_id),
    taluka: (parent, _, ctx) => rowById(ctx, pool, "talukas", parent.taluka_id),
    village: (parent, _, ctx) => rowById(ctx, pool, "villages", parent.village_id),
    city: (parent, _, ctx) => rowById(ctx, pool, "cities", parent.city_id),
    candidates: async (parent) => {
      const res = await pool.query(
        'SELECT * FROM candidates WHERE organization_id = $1 AND is_active = true ORDER BY full_name',
        [parent.id]
      );
      return res.rows;
    },
    image_sets: async (parent) => {
      const res = await pool.query(
        'SELECT * FROM organization_image_sets WHERE organization_id = $1 AND is_deleted = false ORDER BY set_index',
        [parent.id]
      );
      return res.rows;
    },
    delimitation_sets: async (parent) => {
      const res = await pool.query(
        'SELECT * FROM delimitation_sets WHERE organization_id = $1 AND is_deleted = false ORDER BY created_at DESC',
        [parent.id]
      );
      return res.rows;
    },
    elections: async (parent) => {
      const res = await pool.query(
        'SELECT * FROM elections WHERE organization_id = $1 AND is_deleted = false ORDER BY year DESC',
        [parent.id]
      );
      return res.rows;
    }
  },
  Query: {
    getOrganizations: async (_, { is_active }, { user }) => {
      checkAuth(user);
      const conditions = ['is_deleted = false'];
      const params = [];
      if (is_active !== undefined && is_active !== null) {
        params.push(is_active);
        conditions.push(`is_active = $${params.length}`);
      }
      const query = `SELECT * FROM organizations WHERE ${conditions.join(' AND ')} ORDER BY type, name`;
      const result = await pool.query(query, params);
      return result.rows;
    },
    getOrganizationById: async (_, { id }, { user }) => {
      checkAuth(user);
      const query = "SELECT * FROM organizations WHERE id = $1 AND is_deleted = false";
      const result = await pool.query(query, [id]);
      if (result.rows.length === 0) throw new Error("Organization not found");
      return result.rows[0];
    }
  },
  Mutation: {
    createOrganization: async (_, { input }, { user }) => {
      checkAuth(user);
      const { name, display_name, type, district_id, taluka_id, village_id, city_id } = input;

      // Auto-generate system_name from geography
      const systemName = await buildSystemName(type, district_id, taluka_id, village_id, city_id);

      const query = `
        INSERT INTO organizations (name, system_name, display_name, type, district_id, taluka_id, village_id, city_id)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *
      `;
      const result = await pool.query(query, [
        name, systemName, display_name || systemName,
        type, district_id, taluka_id, village_id, city_id
      ]);
      return result.rows[0];
    },
    updateOrganization: async (_, { input }, { user }) => {
      checkAuth(user);
      const { id, name, display_name, type, district_id, taluka_id, village_id, city_id, is_active } = input;
      
      let query = "UPDATE organizations SET ";
      let fields = [];
      let values = [];
      let count = 1;

      if (name !== undefined)        { fields.push(`name = $${count++}`);         values.push(name); }
      if (display_name !== undefined) { fields.push(`display_name = $${count++}`); values.push(display_name); }
      if (type !== undefined)        { fields.push(`type = $${count++}`);         values.push(type); }
      if (district_id !== undefined) { fields.push(`district_id = $${count++}`);  values.push(district_id); }
      if (taluka_id !== undefined)   { fields.push(`taluka_id = $${count++}`);    values.push(taluka_id); }
      if (village_id !== undefined)  { fields.push(`village_id = $${count++}`);   values.push(village_id); }
      if (city_id !== undefined)     { fields.push(`city_id = $${count++}`);      values.push(city_id); }
      if (is_active !== undefined)   { fields.push(`is_active = $${count++}`);    values.push(is_active); }

      // Re-generate system_name if geographic params changed
      if (type !== undefined || district_id !== undefined || taluka_id !== undefined || village_id !== undefined || city_id !== undefined) {
        // Fetch current record to fill gaps
        const current = await pool.query('SELECT * FROM organizations WHERE id = $1', [id]);
        if (current.rows.length > 0) {
          const cur = current.rows[0];
          const newSystemName = await buildSystemName(
            type !== undefined ? type : cur.type,
            district_id !== undefined ? district_id : cur.district_id,
            taluka_id !== undefined ? taluka_id : cur.taluka_id,
            village_id !== undefined ? village_id : cur.village_id,
            city_id !== undefined ? city_id : cur.city_id
          );
          fields.push(`system_name = $${count++}`);
          values.push(newSystemName);
        }
      }

      if (fields.length === 0) return null;
      fields.push(`updated_at = NOW()`);
      
      values.push(id);
      query += fields.join(", ") + ` WHERE id = $${count} RETURNING *`;
      const result = await pool.query(query, values);
      return result.rows[0];
    },
    deleteOrganization: async (_, { id }, { user }) => {
      checkAuth(user);
      const query = "UPDATE organizations SET is_deleted = true WHERE id = $1 RETURNING id";
      const result = await pool.query(query, [id]);
      return result.rowCount > 0;
    }
  }
};

module.exports = { resolvers };
