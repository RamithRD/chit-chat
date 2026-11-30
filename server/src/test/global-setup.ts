import { migrate } from '../db/migrate.js';
import { pool } from '../db/pool.js';

// Runs once in the main process before any worker starts. Migrating from the
// test files themselves would let parallel workers race to apply the same file.
export default async function setup(): Promise<void> {
  await migrate();
  await pool.end();
}
