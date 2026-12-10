import fs from 'fs';
import path from 'path';
import { env } from '../config/env';
import { describeDatabaseTarget, pool } from './pool';

export async function runMigrations(): Promise<void> {
  if (!env.databaseUrl) {
    throw new Error('[Migrate] DATABASE_URL is missing. Aborting migrations before opening database pool.');
  }

  const localDir = path.resolve(__dirname, 'migrations');
  const fallbackDir = path.resolve(__dirname, '../../src/db/migrations');
  const migrationsDir = fs.existsSync(localDir) ? localDir : fallbackDir;
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  console.log(`[Migrate] Running migrations (${describeDatabaseTarget(env.databaseUrl)})`);
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id SERIAL PRIMARY KEY,
        filename VARCHAR(255) UNIQUE NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    for (const file of files) {
      const existing = await client.query(
        'SELECT 1 FROM schema_migrations WHERE filename = $1',
        [file]
      );
      if (existing.rowCount && existing.rowCount > 0) {
        continue;
      }

      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf-8');
      console.log(`[Migrate] Applying ${file}...`);
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          'INSERT INTO schema_migrations (filename) VALUES ($1)',
          [file]
        );
        await client.query('COMMIT');
        console.log(`[Migrate] Applied ${file}`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }
  } finally {
    client.release();
  }
}

if (require.main === module) {
  runMigrations()
    .then(async () => {
      console.log('[Migrate] All migrations complete.');
      await pool.end();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error('[Migrate] Migration failed:', err);
      await pool.end();
      process.exit(1);
    });
}
