import pg from 'pg';
import { config } from '../config.js';

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  connectionTimeoutMillis: 5000,
});

// pg emits 'error' on idle clients when Postgres restarts; with no listener
// Node treats that as an uncaught exception and the whole server exits.
pool.on('error', (err) => console.error('idle pg client error', err.message));
