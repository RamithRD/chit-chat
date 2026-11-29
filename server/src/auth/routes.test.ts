import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { SESSION_COOKIE_NAME } from '@chitchat/shared';
import { createApp } from '../app.js';
import { pool } from '../db/pool.js';

let server: Server;
let base: string;

beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

// Unique per call, so tests can run in any order against a shared database.
const uniqueName = () => `u_${randomBytes(6).toString('hex')}`;
const PASSWORD = 'correct horse';

function post(path: string, body?: unknown, cookie?: string) {
  return fetch(base + path, {
    method: 'POST',
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body:
      body === undefined
        ? undefined
        : typeof body === 'string'
          ? body
          : JSON.stringify(body),
  });
}

function me(cookie?: string) {
  return fetch(`${base}/api/me`, { headers: cookie ? { Cookie: cookie } : {} });
}

function sessionCookie(res: Response): string {
  const header = res.headers
    .getSetCookie()
    .find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`));
  expect(header).toBeDefined();
  return header!.split(';')[0]!;
}

async function register(username = uniqueName()) {
  const res = await post('/api/register', { username, password: PASSWORD });
  expect(res.status).toBe(201);
  return { username, res, cookie: sessionCookie(res) };
}

test('register sets a cookie that /api/me accepts', async () => {
  const { username, res, cookie } = await register();
  const { user } = await res.json();
  expect(user).toEqual({ id: expect.any(String), username });

  const setCookie = res.headers.getSetCookie()[0]!;
  expect(setCookie).toContain('HttpOnly');
  expect(setCookie).toContain('SameSite=Lax');
  expect(setCookie).toContain('Path=/');
  expect(setCookie).toContain('Max-Age=604800');
  expect(setCookie).not.toContain('Secure');

  const meRes = await me(cookie);
  expect(meRes.status).toBe(200);
  expect(await meRes.json()).toEqual({ user });
});

test('/api/me without a cookie is 401', async () => {
  const res = await me();
  expect(res.status).toBe(401);
  expect(await res.json()).toMatchObject({ code: 'unauthenticated' });
});

test('a duplicate username is 409', async () => {
  const { username } = await register();
  const res = await post('/api/register', { username, password: PASSWORD });
  expect(res.status).toBe(409);
  expect(await res.json()).toMatchObject({ code: 'username_taken' });
});

test('an invalid username and a short password are 400', async () => {
  const cases = [
    { username: 'ab', password: PASSWORD },
    { username: 'has space', password: PASSWORD },
    { username: uniqueName(), password: 'short' },
    { username: uniqueName(), password: 'x'.repeat(201) },
    { username: uniqueName() },
    { username: 42, password: PASSWORD },
  ];
  for (const body of cases) {
    const res = await post('/api/register', body);
    expect(res.status, JSON.stringify(body)).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'invalid_input' });
  }
});

test('malformed, oversized and missing bodies are 400 invalid_input', async () => {
  const bodies = ['{not json', JSON.stringify({ pad: 'x'.repeat(11_000) })];
  for (const body of bodies) {
    const res = await post('/api/register', body);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'invalid_input' });
  }
  const empty = await post('/api/login');
  expect(empty.status).toBe(400);
  expect(await empty.json()).toMatchObject({ code: 'invalid_input' });
});

test('login works and returns the same user', async () => {
  const { username, res } = await register();
  const { user } = await res.json();
  const login = await post('/api/login', { username, password: PASSWORD });
  expect(login.status).toBe(200);
  expect(await login.json()).toEqual({ user });
  expect((await me(sessionCookie(login))).status).toBe(200);
});

test('wrong password and unknown user give the same 401', async () => {
  const { username } = await register();
  const wrong = await post('/api/login', { username, password: 'wrong horse' });
  const unknown = await post('/api/login', {
    username: uniqueName(),
    password: PASSWORD,
  });
  expect(wrong.status).toBe(401);
  expect(unknown.status).toBe(401);
  const wrongBody = await wrong.json();
  expect(wrongBody).toMatchObject({ code: 'invalid_credentials' });
  expect(await unknown.json()).toEqual(wrongBody);
  expect(wrong.headers.getSetCookie()).toEqual([]);
});

test('logout ends the session', async () => {
  const { cookie } = await register();
  const res = await post('/api/logout', undefined, cookie);
  expect(res.status).toBe(204);
  expect(res.headers.getSetCookie()[0]).toContain('Max-Age=0');
  expect((await me(cookie)).status).toBe(401);
});

test('logout without a session still succeeds', async () => {
  expect((await post('/api/logout')).status).toBe(204);
});

test('an expired session is 401', async () => {
  const { username, cookie } = await register();
  await pool.query(
    `update sessions set expires_at = now() - interval '1 second'
      where user_id = (select id from users where username = $1)`,
    [username],
  );
  const res = await me(cookie);
  expect(res.status).toBe(401);
  expect(await res.json()).toMatchObject({ code: 'unauthenticated' });
});

test('the username is trimmed and stored lowercase', async () => {
  const name = uniqueName();
  const res = await post('/api/register', {
    username: `  ${name.toUpperCase()} `,
    password: PASSWORD,
  });
  expect(res.status).toBe(201);
  expect((await res.json()).user.username).toBe(name);

  const { rows } = await pool.query(
    'select username from users where username = $1',
    [name],
  );
  expect(rows).toHaveLength(1);

  const login = await post('/api/login', {
    username: name.toUpperCase(),
    password: PASSWORD,
  });
  expect(login.status).toBe(200);
});

test('only hashes are stored, never the password or the token', async () => {
  const { username, cookie } = await register();
  const { rows } = await pool.query(
    `select u.password_hash, s.token_hash
       from users u join sessions s on s.user_id = u.id
      where u.username = $1`,
    [username],
  );
  expect(rows[0].password_hash).toMatch(/^scrypt\$/);
  expect(rows[0].password_hash).not.toContain(PASSWORD);
  expect(rows[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
  expect(cookie).not.toContain(rows[0].token_hash);
});
