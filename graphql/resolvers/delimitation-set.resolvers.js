const pool = require('../../database/index');
const { rowById, candidateImageSets } = require('../loaders');

const checkAuth = (user) => {
  if (!user || (user.role.toUpperCase() !== 'ADMINISTRATOR' && user.role.toUpperCase() !== 'OWNER')) {
    throw new Error('Unauthorized');
  }
};

const resolvers = {
  DelimitationSet: {
    organization: (parent, _, ctx) => rowById(ctx, pool, 'organizations', parent.organization_id),
    electoral_zones: async (parent) => {
      const res = await pool.query(
        'SELECT * FROM electoral_zones WHERE delimitation_set_id = $1 AND is_deleted = false ORDER BY order_index, name',
        [parent.id]
      );
      return res.rows;
    },
    zone_count: async (parent) => {
      const res = await pool.query(
        'SELECT COUNT(*) as cnt FROM electoral_zones WHERE delimitation_set_id = $1 AND is_deleted = false',
        [parent.id]
      );
      return parseInt(res.rows[0].cnt, 10);
    }
  },
  Query: {
    getDelimitationSets: async (_, { organization_id }, { user }) => {
      checkAuth(user);
      const res = await pool.query(
        'SELECT * FROM delimitation_sets WHERE organization_id = $1 AND is_deleted = false ORDER BY created_at DESC',
        [organization_id]
      );
      return res.rows;
    },
    getDelimitationSet: async (_, { id }, { user }) => {
      checkAuth(user);
      const res = await pool.query(
        'SELECT * FROM delimitation_sets WHERE id = $1 AND is_deleted = false',
        [id]
      );
      if (res.rows.length === 0) throw new Error('Delimitation set not found');
      return res.rows[0];
    }
  },
  Mutation: {
    createDelimitationSet: async (_, { organization_id, version_name, effective_year }, { user }) => {
      checkAuth(user);
      const res = await pool.query(
        `INSERT INTO delimitation_sets (organization_id, version_name, effective_year, status, created_by)
         VALUES ($1, $2, $3, 'DRAFT', $4) RETURNING *`,
        [organization_id, version_name, effective_year, user.userid]
      );
      return res.rows[0];
    },

    updateDelimitationSet: async (_, { id, version_name, status, effective_year }, { user }) => {
      checkAuth(user);

      // If promoting to ACTIVE, first archive any other ACTIVE sets for same org
      if (status === 'ACTIVE') {
        const current = await pool.query('SELECT * FROM delimitation_sets WHERE id = $1', [id]);
        if (current.rows.length > 0) {
          await pool.query(
            `UPDATE delimitation_sets SET status = 'ARCHIVED', updated_at = NOW()
             WHERE organization_id = $1 AND status = 'ACTIVE' AND id != $2 AND is_deleted = false`,
            [current.rows[0].organization_id, id]
          );
        }
      }

      const fields = [];
      const values = [];
      let count = 1;
      if (version_name !== undefined) { fields.push(`version_name = $${count++}`); values.push(version_name); }
      if (status !== undefined) { fields.push(`status = $${count++}`); values.push(status); }
      if (effective_year !== undefined) { fields.push(`effective_year = $${count++}`); values.push(effective_year); }
      if (fields.length === 0) return null;
      fields.push('updated_at = NOW()');
      fields.push(`updated_by = $${count++}`);
      values.push(user.userid);
      values.push(id);
      const query = `UPDATE delimitation_sets SET ${fields.join(', ')} WHERE id = $${count} RETURNING *`;
      const res = await pool.query(query, values);
      return res.rows[0];
    },

    deleteDelimitationSet: async (_, { id }, { user }) => {
      checkAuth(user);
      // Check if any election references this set
      const elections = await pool.query(
        'SELECT COUNT(*) as cnt FROM elections WHERE delimitation_set_id = $1 AND is_deleted = false',
        [id]
      );
      if (parseInt(elections.rows[0].cnt, 10) > 0) {
        throw new Error('Cannot delete delimitation set that is referenced by active elections. Archive or delete the elections first.');
      }
      const res = await pool.query(
        'UPDATE delimitation_sets SET is_deleted = true, updated_at = NOW() WHERE id = $1 RETURNING id',
        [id]
      );
      return res.rowCount > 0;
    },

    cloneDelimitationSet: async (_, { source_id, new_version_name }, { user }) => {
      checkAuth(user);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        // Get source
        const source = await client.query('SELECT * FROM delimitation_sets WHERE id = $1', [source_id]);
        if (source.rows.length === 0) throw new Error('Source delimitation set not found');
        const src = source.rows[0];

        // Create new set
        const newSet = await client.query(
          `INSERT INTO delimitation_sets (organization_id, version_name, effective_year, status, created_by)
           VALUES ($1, $2, $3, 'DRAFT', $4) RETURNING *`,
          [src.organization_id, new_version_name, src.effective_year, user.userid]
        );
        const newSetId = newSet.rows[0].id;

        // Clone zones (without parent_zone_id first)
        const zones = await client.query(
          'SELECT * FROM electoral_zones WHERE delimitation_set_id = $1 AND is_deleted = false ORDER BY id',
          [source_id]
        );
        const oldToNew = {};
        for (const z of zones.rows) {
          const cloned = await client.query(
            `INSERT INTO electoral_zones (delimitation_set_id, organization_id, name, zone_type, seat_count, max_seat_index, order_index, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
            [newSetId, z.organization_id, z.name, z.zone_type, z.seat_count, z.max_seat_index, z.order_index, user.userid]
          );
          oldToNew[z.id] = cloned.rows[0].id;
        }

        // Set parent_zone_ids
        for (const z of zones.rows) {
          if (z.parent_zone_id && oldToNew[z.parent_zone_id]) {
            await client.query(
              'UPDATE electoral_zones SET parent_zone_id = $1 WHERE id = $2',
              [oldToNew[z.parent_zone_id], oldToNew[z.id]]
            );
          }
        }

        // Clone village assignments
        const assignments = await client.query(
          'SELECT * FROM electoral_zone_villages WHERE delimitation_set_id = $1',
          [source_id]
        );
        for (const a of assignments.rows) {
          if (oldToNew[a.electoral_zone_id]) {
            await client.query(
              'INSERT INTO electoral_zone_villages (electoral_zone_id, village_id, delimitation_set_id) VALUES ($1, $2, $3)',
              [oldToNew[a.electoral_zone_id], a.village_id, newSetId]
            );
          }
        }

        await client.query('COMMIT');
        return newSet.rows[0];
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    }
  }
};

module.exports = { resolvers };
