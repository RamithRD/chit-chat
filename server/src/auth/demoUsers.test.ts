import { afterAll, expect, test } from 'vitest';
import { config } from '../config.js';
import { pool } from '../db/pool.js';
import { useTestServer, getJson, postJson } from '../test/realtime.js';
import { DEMO_PASSWORD, DEMO_USERNAMES, seedDemoUsers } from './demoUsers.js';

useTestServer();

afterAll(() => {
  config.seedDemoUsers = false;
});

async function demoRows() {
  const { rows } = await pool.query<{ username: string; hash: string }>(
    `select username, password_hash as hash
       from users
      where username = any($1)
      order by username`,
    [DEMO_USERNAMES],
  );
  return rows;
}

test('seeding creates alice and bob, who can log in', async () => {
  await seedDemoUsers();
  expect((await demoRows()).map((row) => row.username)).toEqual([
    'alice',
    'bob',
  ]);
  for (const username of DEMO_USERNAMES) {
    const res = await postJson('/api/login', {
      username,
      password: DEMO_PASSWORD,
    });
    expect(res.status).toBe(200);
  }
});

test('seeding again leaves the existing accounts untouched', async () => {
  await seedDemoUsers();
  const before = await demoRows();
  await seedDemoUsers();
  expect(await demoRows()).toEqual(before);
});

test('/health carries the login hint only when seeding is on', async () => {
  config.seedDemoUsers = false;
  expect(await (await getJson('/health')).json()).toEqual({
    status: 'ok',
    db: 'up',
  });

  config.seedDemoUsers = true;
  expect(await (await getJson('/health')).json()).toEqual({
    status: 'ok',
    db: 'up',
    demoLogin: { usernames: ['alice', 'bob'], password: 'chitchat-demo' },
  });
});
