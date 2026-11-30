import { defineConfig } from 'vitest/config';

// Tests register users and send messages, so they get a database of their
// own, on the same Postgres server as the app's. Only the database name in
// the URL changes; the global setup creates it if it is missing.
const testDatabaseUrl = new URL(
  // The same default as server/src/config.ts.
  process.env.DATABASE_URL ??
    'postgres://chitchat:chitchat@localhost:5432/chitchat',
);
testDatabaseUrl.pathname = '/chitchat_test';

export default defineConfig({
  test: {
    globalSetup: './server/src/test/global-setup.ts',
    env: { DATABASE_URL: testDatabaseUrl.toString() },
  },
});
