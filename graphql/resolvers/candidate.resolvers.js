const path = require('path');
const fs = require('fs');
const pool = require('../../database/index');

const checkAuth = (user) => {
  if (!user || !user.role || (user.role.toUpperCase() !== 'ADMINISTRATOR' && user.role.toUpperCase() !== 'OWNER')) {
    throw new Error('Unauthorized: Only Admin and Master admin can register or modify candidates.');
  }
};

const { rowById, candidateImageSets } = require('../loaders');

const candidateResolvers = {
  Candidate: {
    // Batched per request (see graphql/loaders.js): one query per table, not per candidate.
    political_party: (parent, _, ctx) => rowById(ctx, ctx.pool, 'political_parties', parent.party_id),
    organization: (parent, _, ctx) => rowById(ctx, ctx.pool, 'organizations', parent.organization_id),
    election: (parent, _, ctx) => rowById(ctx, ctx.pool, 'elections', parent.election_id),
    electoral_zone: (parent, _, ctx) => rowById(ctx, ctx.pool, 'electoral_zones', parent.electoral_zone_id),
    image_sets: (parent, _, ctx) => candidateImageSets(ctx, ctx.pool, parent.id),
  },
  Query: {
    getCandidates: async (_, { organization_id, is_active, election_id }, { pool }) => {
      try {
        const conditions = [];
        const values = [];
        if (organization_id) {
          values.push(organization_id);
          conditions.push(`organization_id = $${values.length}`);
        }
        if (is_active !== undefined && is_active !== null) {
          values.push(is_active);
          conditions.push(`is_active = $${values.length}`);
        }
        if (election_id) {
          values.push(election_id);
          conditions.push(`election_id = $${values.length}`);
        }
        const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const query = `SELECT * FROM candidates ${where} ORDER BY full_name ASC`;
        const result = await pool.query(query, values);
        return result.rows;
      } catch (err) {
        throw new Error(`Failed to fetch candidates: ${err.message}`);
      }
    },
    getLegacyCandidates: async (_, __, { pool, user }) => {
      checkAuth(user);
      try {
        const result = await pool.query(
          `SELECT * FROM candidates WHERE seat_name IS NOT NULL AND seat_name != '' AND electoral_zone_id IS NULL ORDER BY full_name`
        );
        return result.rows;
      } catch (err) {
        throw new Error(`Failed to fetch legacy candidates: ${err.message}`);
      }
    },
    getCandidate: async (_, { id }, { pool }) => {
      try {
        const query = 'SELECT * FROM candidates WHERE id = $1';
        const result = await pool.query(query, [id]);
        return result.rows[0];
      } catch (err) {
        throw new Error(`Failed to fetch candidate: ${err.message}`);
      }
    },
  },
  Mutation: {
    createCandidate: async (_, args, { pool, user }) => {
      checkAuth(user);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const {
          full_name, electoral_roll_name, mobile_number, party_id, 
          seat_name, organization_id, election_id, electoral_zone_id, seat_index,
          is_active, evm_index
        } = args;

        const query = `
          INSERT INTO candidates (
            full_name, electoral_roll_name, mobile_number, party_id, 
            seat_name, organization_id, election_id, electoral_zone_id, seat_index,
            is_active, evm_index
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
          RETURNING *
        `;
        const values = [
          full_name, electoral_roll_name, mobile_number, party_id, 
          seat_name, organization_id, election_id || null, electoral_zone_id || null, seat_index || null,
          is_active !== undefined ? is_active : true, evm_index
        ];
        const result = await client.query(query, values);
        const newCandidate = result.rows[0];

        // AUTO-PROVISION: Create empty image set entries for every org set
        if (newCandidate.organization_id) {
          await client.query(`
            INSERT INTO candidate_image_sets (candidate_id, org_image_set_id)
            SELECT $1, id FROM organization_image_sets 
            WHERE organization_id = $2 AND is_deleted = false
            ON CONFLICT DO NOTHING
          `, [newCandidate.id, newCandidate.organization_id]);
        }

        await client.query('COMMIT');
        return newCandidate;
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Failed to create candidate: ${err.message}`);
      } finally {
        client.release();
      }
    },
    updateCandidate: async (_, args, { pool, user }) => {
      checkAuth(user);
      try {
        const id = args.id;
        const fields = [];
        const values = [];
        let count = 1;

        const updatableFields = [
          'full_name', 'electoral_roll_name', 'mobile_number', 'party_id', 
          'seat_name', 'organization_id', 'election_id', 'electoral_zone_id', 'seat_index',
          'is_active', 'evm_index'
        ];

        for (const field of updatableFields) {
          if (args[field] !== undefined) {
            fields.push(`${field} = $${count++}`);
            values.push(args[field]);
          }
        }

        if (fields.length === 0) return null;

        fields.push(`updated_at = NOW()`);
        
        values.push(id);
        const query = `
          UPDATE candidates
          SET ${fields.join(', ')}
          WHERE id = $${count}
          RETURNING *
        `;

        const result = await pool.query(query, values);
        return result.rows[0];
      } catch (err) {
        throw new Error(`Failed to update candidate: ${err.message}`);
      }
    },
    deleteCandidate: async (_, { id }, { pool, user }) => {
      checkAuth(user);
      try {
        const query = 'DELETE FROM candidates WHERE id = $1 RETURNING id';
        const result = await pool.query(query, [id]);
        return result.rowCount > 0;
      } catch (err) {
        throw new Error(`Failed to delete candidate: ${err.message}`);
      }
    },
    migrateCandidateToZone: async (_, { candidate_id, election_id, electoral_zone_id, seat_index }, { pool, user }) => {
      checkAuth(user);
      try {
        // Verify org isolation: candidate org must match zone org
        const candidate = await pool.query('SELECT * FROM candidates WHERE id = $1', [candidate_id]);
        if (candidate.rows.length === 0) throw new Error('Candidate not found');
        const zone = await pool.query('SELECT * FROM electoral_zones WHERE id = $1', [electoral_zone_id]);
        if (zone.rows.length === 0) throw new Error('Electoral zone not found');
        if (String(candidate.rows[0].organization_id) !== String(zone.rows[0].organization_id)) {
          throw new Error('Candidate organization does not match zone organization');
        }

        const result = await pool.query(
          `UPDATE candidates SET election_id = $1, electoral_zone_id = $2, seat_index = $3, updated_at = NOW()
           WHERE id = $4 RETURNING *`,
          [election_id, electoral_zone_id, seat_index || null, candidate_id]
        );
        return result.rows[0];
      } catch (err) {
        throw new Error(`Migration failed: ${err.message}`);
      }
    },
    uploadCandidateImage: async (_, { candidate_id, angle, image }, { pool, user }) => {
      checkAuth(user);
      try {
        const validAngles = ['front', 'left', 'right'];
        if (!validAngles.includes(angle)) {
          throw new Error(`Invalid angle. Must be one of: ${validAngles.join(', ')}`);
        }

        const columnMap = { front: 'img_front', left: 'img_left', right: 'img_right' };
        const column = columnMap[angle];

        // Fetch OLD file path before overwriting (for garbage cleanup)
        const existing = await pool.query(
          `SELECT ${column} FROM candidates WHERE id = $1`, [candidate_id]
        );
        const oldRelativePath = existing.rows[0]?.[column]; // e.g. "/uploads/candidates/xxx.png"

        // ─── Save new file ────────────────────────────────────────────────
        const resolvedImage = await image;
        const { createReadStream } = resolvedImage;

        const uploadDir = path.join(__dirname, '..', '..', 'uploads', 'candidates');
        if (!fs.existsSync(uploadDir)) {
          fs.mkdirSync(uploadDir, { recursive: true });
        }

        const newFileName = `candidate_${candidate_id}_${angle}_${Date.now()}.png`;
        const savedPath = path.join(uploadDir, newFileName);
        const imageUrl = `/uploads/candidates/${newFileName}`;

        await new Promise((resolve, reject) => {
          createReadStream()
            .pipe(fs.createWriteStream(savedPath))
            .on('finish', resolve)
            .on('error', reject);
        });

        // ─── Update DB ─────────────────────────────────────────────────────
        const result = await pool.query(
          `UPDATE candidates SET ${column} = $1, updated_at = NOW() WHERE id = $2 RETURNING *`,
          [imageUrl, candidate_id]
        );

        // ─── Garbage collect old file (after successful DB update) ─────────
        if (oldRelativePath) {
          try {
            // Strip the leading "/" then resolve from the uploads root
            const relativePart = oldRelativePath.replace(/^\//, ''); // "uploads/candidates/xxx.png"
            const oldAbsPath = path.join(__dirname, '..', '..', relativePart);
            if (fs.existsSync(oldAbsPath)) {
              fs.unlinkSync(oldAbsPath);
              console.log(`🗑️  Deleted old candidate image: ${oldAbsPath}`);
            }
          } catch (deleteErr) {
            console.warn(`⚠️  Could not delete old image: ${deleteErr.message}`);
            // Non-fatal – don't fail the upload because of a stale file
          }
        }

        return result.rows[0];
      } catch (err) {
        throw new Error(`Failed to upload candidate image: ${err.message}`);
      }
    },
  },
};

module.exports = { resolvers: candidateResolvers };
