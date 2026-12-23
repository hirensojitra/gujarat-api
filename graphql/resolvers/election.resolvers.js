const pool = require('../../database/index');
const { rowById, candidateImageSets } = require('../loaders');

const checkAuth = (user) => {
  if (!user || (user.role.toUpperCase() !== 'ADMINISTRATOR' && user.role.toUpperCase() !== 'OWNER')) {
    throw new Error('Unauthorized');
  }
};

const resolvers = {
  Election: {
    organization: (parent, _, ctx) => rowById(ctx, pool, 'organizations', parent.organization_id),
    delimitation_set: (parent, _, ctx) => rowById(ctx, pool, 'delimitation_sets', parent.delimitation_set_id),
    candidate_count: async (parent) => {
      const res = await pool.query(
        'SELECT COUNT(*) as cnt FROM candidates WHERE election_id = $1',
        [parent.id]
      );
      return parseInt(res.rows[0].cnt, 10);
    }
  },
  Query: {
    getElections: async (_, { organization_id }, { user }) => {
      checkAuth(user);
      const conditions = ['is_deleted = false'];
      const params = [];
      if (organization_id) {
        params.push(organization_id);
        conditions.push(`organization_id = $${params.length}`);
      }
      const query = `SELECT * FROM elections WHERE ${conditions.join(' AND ')} ORDER BY year DESC, name`;
      const res = await pool.query(query, params);
      return res.rows;
    },
    getElection: async (_, { id }, { user }) => {
      checkAuth(user);
      const res = await pool.query('SELECT * FROM elections WHERE id = $1 AND is_deleted = false', [id]);
      if (res.rows.length === 0) throw new Error('Election not found');
      return res.rows[0];
    }
  },
  Mutation: {
    createElection: async (_, { name, year, organization_id, delimitation_set_id }, { user }) => {
      checkAuth(user);

      // Verify delimitation set belongs to the same organization
      const delimSet = await pool.query(
        'SELECT * FROM delimitation_sets WHERE id = $1 AND is_deleted = false',
        [delimitation_set_id]
      );
      if (delimSet.rows.length === 0) throw new Error('Delimitation set not found');
      if (String(delimSet.rows[0].organization_id) !== String(organization_id)) {
        throw new Error('Delimitation set does not belong to this organization');
      }

      const res = await pool.query(
        `INSERT INTO elections (name, year, organization_id, delimitation_set_id, created_by)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [name, year, organization_id, delimitation_set_id, user.userid]
      );
      return res.rows[0];
    },

    updateElection: async (_, args, { user }) => {
      checkAuth(user);
      const { id, name, year, delimitation_set_id, is_active } = args;

      // If changing delimitation_set_id, verify org isolation
      if (delimitation_set_id !== undefined) {
        const election = await pool.query('SELECT * FROM elections WHERE id = $1', [id]);
        if (election.rows.length === 0) throw new Error('Election not found');
        const delimSet = await pool.query(
          'SELECT * FROM delimitation_sets WHERE id = $1 AND is_deleted = false',
          [delimitation_set_id]
        );
        if (delimSet.rows.length === 0) throw new Error('Delimitation set not found');
        if (String(delimSet.rows[0].organization_id) !== String(election.rows[0].organization_id)) {
          throw new Error('Delimitation set does not belong to this organization');
        }
      }

      const fields = [];
      const values = [];
      let count = 1;
      if (name !== undefined) { fields.push(`name = $${count++}`); values.push(name); }
      if (year !== undefined) { fields.push(`year = $${count++}`); values.push(year); }
      if (delimitation_set_id !== undefined) { fields.push(`delimitation_set_id = $${count++}`); values.push(delimitation_set_id); }
      if (is_active !== undefined) { fields.push(`is_active = $${count++}`); values.push(is_active); }
      if (fields.length === 0) return null;
      fields.push('updated_at = NOW()');
      fields.push(`updated_by = $${count++}`);
      values.push(user.userid);
      values.push(id);
      const query = `UPDATE elections SET ${fields.join(', ')} WHERE id = $${count} RETURNING *`;
      const res = await pool.query(query, values);
      return res.rows[0];
    },

    deleteElection: async (_, { id }, { user }) => {
      checkAuth(user);
      // Check for candidates
      const candidates = await pool.query(
        'SELECT COUNT(*) as cnt FROM candidates WHERE election_id = $1',
        [id]
      );
      if (parseInt(candidates.rows[0].cnt, 10) > 0) {
        throw new Error('Cannot delete election with assigned candidates. Remove candidates first.');
      }
      const res = await pool.query(
        'UPDATE elections SET is_deleted = true, updated_at = NOW() WHERE id = $1 RETURNING id',
        [id]
      );
      return res.rowCount > 0;
    }
  }
};

module.exports = { resolvers };
