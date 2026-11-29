import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { createApp } from './app.js';
import { pool } from './db/pool.js';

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

test('an unknown /api path is a JSON 404, whatever the method', async () => {
  for (const method of ['GET', 'POST', 'DELETE']) {
    const res = await fetch(`${base}/api/no-such-route`, { method });
    expect(res.status, method).toBe(404);
    expect(await res.json()).toEqual({
      code: 'not_found',
      detail: expect.any(String),
    });
  }
});

test('responses do not advertise the framework', async () => {
  const res = await fetch(`${base}/health`);
  expect(res.headers.has('x-powered-by')).toBe(false);
});

test('an unknown non-API path is left to the static client', async () => {
  const res = await fetch(`${base}/no-such-page`);
  expect(res.status).toBe(404);
  expect(res.headers.get('content-type')).not.toContain('json');
});

test('an unexpected failure is a 500 that hides the cause', async () => {
  // Stands in for the database failing mid-request, which cannot be
  // triggered on demand against a healthy Postgres.
  const query = vi
    .spyOn(pool, 'query')
    .mockRejectedValueOnce(new Error('secret detail from the driver'));
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const res = await fetch(`${base}/api/me`, {
      headers: { Cookie: 'sid=anything' },
    });
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      code: 'internal_error',
      detail: expect.any(String),
    });
    expect(text).not.toContain('secret detail');
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('/me'),
      expect.objectContaining({ message: 'secret detail from the driver' }),
    );
  } finally {
    query.mockRestore();
    log.mockRestore();
  }
});
