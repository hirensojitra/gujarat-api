const pool = require('../../database/index');
const { rowById, candidateImageSets } = require('../loaders');

const checkAuth = (user) => {
  if (!user || (user.role.toUpperCase() !== 'ADMINISTRATOR' && user.role.toUpperCase() !== 'OWNER')) {
    throw new Error('Unauthorized');
  }
};

const resolvers = {
  ElectoralZone: {
    parent_zone: (parent, _, ctx) => rowById(ctx, pool, 'electoral_zones', parent.parent_zone_id),
    child_zones: async (parent) => {
      const res = await pool.query(
        'SELECT * FROM electoral_zones WHERE parent_zone_id = $1 AND is_deleted = false ORDER BY order_index, name',
        [parent.id]
      );
      return res.rows;
    },
    villages: async (parent) => {
      const res = await pool.query(
        `SELECT v.* FROM villages v
         JOIN electoral_zone_villages ezv ON v.id = ezv.village_id
         WHERE ezv.electoral_zone_id = $1
         ORDER BY v.name`,
        [parent.id]
      );
      return res.rows;
    }
  },
  ZoneVillageAssignment: {
    village: (parent, _, ctx) => rowById(ctx, pool, 'villages', parent.village_id)
  },
  Query: {
    getElectoralZones: async (_, { delimitation_set_id }, { user }) => {
      checkAuth(user);
      const res = await pool.query(
        'SELECT * FROM electoral_zones WHERE delimitation_set_id = $1 AND is_deleted = false ORDER BY order_index, name',
        [delimitation_set_id]
      );
      return res.rows;
    },
    getElectoralZone: async (_, { id }, { user }) => {
      checkAuth(user);
      const res = await pool.query(
        'SELECT * FROM electoral_zones WHERE id = $1 AND is_deleted = false',
        [id]
      );
      if (res.rows.length === 0) throw new Error('Electoral zone not found');
      return res.rows[0];
    },
    getUnassignedVillages: async (_, { delimitation_set_id, taluka_id }, { user }) => {
      checkAuth(user);
      // Villages belonging to taluka_id that are NOT yet assigned to any zone in this delimitation set
      const res = await pool.query(
        `SELECT v.* FROM villages v
         WHERE v.taluka_id = $1 AND v.is_deleted = false
         AND v.id NOT IN (
           SELECT village_id FROM electoral_zone_villages WHERE delimitation_set_id = $2
         )
         ORDER BY v.name`,
        [taluka_id, delimitation_set_id]
      );
      return res.rows;
    }
  },
  Mutation: {
    createElectoralZone: async (_, args, { user }) => {
      checkAuth(user);
      const {
        delimitation_set_id, organization_id, name, zone_type,
        parent_zone_id, seat_count, max_seat_index, order_index
      } = args;

      // Verify delimitation set belongs to same org
      const delimSet = await pool.query(
        'SELECT * FROM delimitation_sets WHERE id = $1 AND is_deleted = false',
        [delimitation_set_id]
      );
      if (delimSet.rows.length === 0) throw new Error('Delimitation set not found');
      if (String(delimSet.rows[0].organization_id) !== String(organization_id)) {
        throw new Error('Organization does not match delimitation set');
      }

      // Block modification of ACTIVE sets with candidates
      if (delimSet.rows[0].status === 'ACTIVE') {
        const candCount = await pool.query(
          `SELECT COUNT(*) as cnt FROM candidates c
           JOIN electoral_zones ez ON c.electoral_zone_id = ez.id
           WHERE ez.delimitation_set_id = $1`,
          [delimitation_set_id]
        );
        if (parseInt(candCount.rows[0].cnt, 10) > 0) {
          throw new Error('Cannot modify ACTIVE delimitation set that has candidates assigned. Clone it as a new draft first.');
        }
      }

      // Urban ward: default seat_count=4, max_seat_index=4
      let finalSeatCount = seat_count || 1;
      let finalMaxSeatIndex = max_seat_index;
      if (zone_type === 'URBAN_WARD') {
        finalSeatCount = seat_count || 4;
        finalMaxSeatIndex = max_seat_index || finalSeatCount;
      }

      const res = await pool.query(
        `INSERT INTO electoral_zones
         (delimitation_set_id, organization_id, name, zone_type, parent_zone_id, seat_count, max_seat_index, order_index, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
        [delimitation_set_id, organization_id, name, zone_type, parent_zone_id || null,
         finalSeatCount, finalMaxSeatIndex || null, order_index || 0, user.userid]
      );
      return res.rows[0];
    },

    updateElectoralZone: async (_, args, { user }) => {
      checkAuth(user);
      const { id, name, seat_count, max_seat_index, order_index, is_active } = args;

      const fields = [];
      const values = [];
      let count = 1;
      if (name !== undefined) { fields.push(`name = $${count++}`); values.push(name); }
      if (seat_count !== undefined) { fields.push(`seat_count = $${count++}`); values.push(seat_count); }
      if (max_seat_index !== undefined) { fields.push(`max_seat_index = $${count++}`); values.push(max_seat_index); }
      if (order_index !== undefined) { fields.push(`order_index = $${count++}`); values.push(order_index); }
      if (is_active !== undefined) { fields.push(`is_active = $${count++}`); values.push(is_active); }
      if (fields.length === 0) return null;
      fields.push('updated_at = NOW()');
      fields.push(`updated_by = $${count++}`);
      values.push(user.userid);
      values.push(id);
      const query = `UPDATE electoral_zones SET ${fields.join(', ')} WHERE id = $${count} RETURNING *`;
      const res = await pool.query(query, values);
      return res.rows[0];
    },

    deleteElectoralZone: async (_, { id }, { user }) => {
      checkAuth(user);
      // Check for assigned candidates
      const candidates = await pool.query(
        'SELECT COUNT(*) as cnt FROM candidates WHERE electoral_zone_id = $1',
        [id]
      );
      if (parseInt(candidates.rows[0].cnt, 10) > 0) {
        throw new Error('Cannot delete zone with assigned candidates');
      }
      const res = await pool.query(
        'UPDATE electoral_zones SET is_deleted = true, updated_at = NOW() WHERE id = $1 RETURNING id',
        [id]
      );
      return res.rowCount > 0;
    },

    assignVillagesToZone: async (_, { electoral_zone_id, village_ids, delimitation_set_id }, { user }) => {
      checkAuth(user);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const results = [];
        for (const village_id of village_ids) {
          const res = await client.query(
            `INSERT INTO electoral_zone_villages (electoral_zone_id, village_id, delimitation_set_id)
             VALUES ($1, $2, $3) RETURNING *`,
            [electoral_zone_id, village_id, delimitation_set_id]
          );
          results.push(res.rows[0]);
        }
        await client.query('COMMIT');
        return results;
      } catch (err) {
        await client.query('ROLLBACK');
        if (err.constraint) {
          throw new Error('One or more villages are already assigned to another zone in this delimitation version.');
        }
        throw err;
      } finally {
        client.release();
      }
    },

    removeVillageFromZone: async (_, { electoral_zone_id, village_id, delimitation_set_id }, { user }) => {
      checkAuth(user);
      const res = await pool.query(
        'DELETE FROM electoral_zone_villages WHERE electoral_zone_id = $1 AND village_id = $2 AND delimitation_set_id = $3 RETURNING id',
        [electoral_zone_id, village_id, delimitation_set_id]
      );
      return res.rowCount > 0;
    }
  }
};

module.exports = { resolvers };
