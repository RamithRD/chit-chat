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

try {
  await migrate();
} catch (err) {
  console.error('migration failed, exiting', err);
  process.exit(1);
}

const server = app.listen(config.port, () => {
  console.log(`listening on :${config.port}`);
});

let shuttingDown = false;

function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received, shutting down`);

  // If draining stalls (a hung request, a dead database), exit anyway before
  // Docker's 10s grace period ends in SIGKILL, which would skip all cleanup.
  const force = setTimeout(() => process.exit(1), 8000);
  force.unref();

  // Let in-flight requests finish and close the pool cleanly, so a deploy or
  // `docker compose down` does not drop responses or abort Postgres connections.
  // `docker compose down` does not drop responses or abort Postgres connections.
  server.close(() => {
    void pool.end().finally(() => process.exit(0));
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
