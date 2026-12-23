/**
 * Migration runner — executes create_delimitation_system.sql
 * Usage: node migrations/run_delimitation_migration.js
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const pool = new Pool({
  user: process.env.DB_USERNAME,
  host: process.env.DB_HOST,
  database: process.env.DB_DBNAME,
  password: process.env.DB_PASSWORD,
  port: process.env.DB_PORT || 5432,
  ssl: { rejectUnauthorized: false },
});

async function run() {
  const sqlFile = path.join(__dirname, 'create_delimitation_system.sql');
  const sql = fs.readFileSync(sqlFile, 'utf-8');

  const client = await pool.connect();
  try {
    console.log('🚀 Running delimitation system migration...');
    console.log('─────────────────────────────────────────');

    await client.query(sql);

    console.log('✅ Migration completed successfully!');
    console.log('─────────────────────────────────────────');

    // Verify tables exist
    const tables = await client.query(`
      SELECT table_name FROM information_schema.tables 
      WHERE table_schema = 'public' 
      AND table_name IN ('delimitation_sets', 'elections', 'electoral_zones', 'electoral_zone_villages')
      ORDER BY table_name
    `);
    console.log('📋 Tables verified:', tables.rows.map(r => r.table_name).join(', '));

    // Check new columns on organizations
    const orgCols = await client.query(`
      SELECT column_name FROM information_schema.columns 
      WHERE table_name = 'organizations' AND column_name IN ('system_name', 'display_name')
      ORDER BY column_name
    `);
    console.log(`📊 Organization columns: ${orgCols.rows.map(r => r.column_name).join(', ')}`);

    // Check new columns on candidates
    const candCols = await client.query(`
      SELECT column_name FROM information_schema.columns 
      WHERE table_name = 'candidates' AND column_name IN ('election_id', 'electoral_zone_id', 'seat_index')
      ORDER BY column_name
    `);
    console.log(`📊 Candidate columns: ${candCols.rows.map(r => r.column_name).join(', ')}`);

    // Check triggers
    const triggers = await client.query(`
      SELECT trigger_name FROM information_schema.triggers 
      WHERE trigger_name IN ('trg_validate_electoral_zone', 'trg_validate_zone_village')
    `);
    console.log(`🔒 Triggers: ${triggers.rows.map(r => r.trigger_name).join(', ') || 'None'}`);

  } catch (err) {
    console.error('❌ Migration failed:', err.message);
    if (err.detail) console.error('   Detail:', err.detail);
    if (err.position) {
      const lines = sql.substring(0, parseInt(err.position)).split('\n');
      console.error(`   Near line ${lines.length} in SQL file`);
    }
    process.exit(1);
  } finally {
    client.release();
    await pool.end();
  }
}

run();
