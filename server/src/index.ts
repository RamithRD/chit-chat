import { createApp } from './app.js';
import { seedDemoUsers } from './auth/demoUsers.js';
import { config } from './config.js';
import { migrate } from './db/migrate.js';
import { pool } from './db/pool.js';
import { attachGateway, closeGateway } from './realtime/gateway.js';

const app = createApp();

try {
  await migrate();
  if (config.seedDemoUsers) await seedDemoUsers();
} catch (err) {
  console.error('database setup failed, exiting', err);
  process.exit(1);
}

const server = app.listen(config.port, () => {
  console.log(`listening on :${config.port}`);
});
attachGateway(server);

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
  closeGateway();
  server.close(() => {
    void pool.end().finally(() => process.exit(0));
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
