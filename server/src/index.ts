import { fileURLToPath } from 'node:url';
import express from 'express';
import { config } from './config.js';
import { migrate } from './db/migrate.js';
import { pool } from './db/pool.js';

const app = express();

app.get('/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', db: 'up' });
  } catch {
    res.status(503).json({ status: 'error', db: 'down' });
  }
});

app.use(
  express.static(fileURLToPath(new URL('../../client/dist', import.meta.url))),
);

await migrate();

const server = app.listen(config.port, () => {
  console.log(`listening on :${config.port}`);
});

// Docker stops a container with SIGTERM and SIGKILLs it after a grace period.
// Draining requests and the pool first avoids dropped responses and aborted
// Postgres connections on every deploy or `docker compose down`.
process.on('SIGTERM', () => {
  server.close(() => {
    void pool.end().then(() => process.exit(0));
  });
});
