import pg from 'pg';
import type { TestProject } from 'vitest/node';

async function createDatabaseIfMissing(databaseUrl: string): Promise<void> {
  const url = new URL(databaseUrl);
  const name = url.pathname.slice(1);
  // A database cannot be created from a connection to itself, so this
  // connects to "postgres", the one every server has.
  url.pathname = '/postgres';
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    const { rowCount } = await client.query(
      'select 1 from pg_database where datname = $1',
      [name],
    );
    // CREATE DATABASE takes no parameters. The name comes from
    // vitest.config.ts, not from input, and is quoted as an identifier.
    if (rowCount === 0) await client.query(`create database "${name}"`);
  } finally {
    await client.end();
  }
}

// Runs once in the main process before any worker starts. Migrating from the
// test files themselves would let parallel workers race to apply the same file.
export default async function setup(project: TestProject): Promise<void> {
  // The test database's URL, which vitest.config.ts also hands to every
  // test file.
  const databaseUrl = project.config.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('vitest.config.ts must set DATABASE_URL');
  await createDatabaseIfMissing(databaseUrl);

  // The pool reads the URL when it is first imported, so it is imported
  // only now, after the URL points at the test database.
  process.env.DATABASE_URL = databaseUrl;
  const { migrate } = await import('../db/migrate.js');
  const { pool } = await import('../db/pool.js');
  await migrate();
  await pool.end();
}
