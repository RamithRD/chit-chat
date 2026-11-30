import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { WebSocket } from 'ws';
import {
  MAX_FRAME_BYTES,
  SESSION_COOKIE_NAME,
  type Presence,
  type ServerEvent,
} from '@chitchat/shared';
import { createApp } from '../app.js';
import { pool } from '../db/pool.js';
import { attachGateway, closeGateway } from './gateway.js';
import { socketsOf } from './registry.js';

const PASSWORD = 'correct horse';
const EVENT_TIMEOUT_MS = 2000;

let server: Server;
let host: string;
const clients: Client[] = [];

beforeAll(async () => {
  server = createApp().listen(0);
  attachGateway(server);
  await new Promise((resolve) => server.once('listening', resolve));
  host = `localhost:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => close(client)));
});

afterAll(async () => {
  closeGateway();
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

// ---- HTTP helpers ----

function sessionCookie(res: Response): string {
  return res.headers
    .getSetCookie()
    .find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`))!
    .split(';')[0]!;
}

function postJson(path: string, body?: unknown, cookie?: string) {
  return fetch(`http://${host}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

// A fresh username per call, so tests do not depend on each other.
async function registerUser() {
  const username = `u_${randomBytes(6).toString('hex')}`;
  const res = await postJson('/api/register', { username, password: PASSWORD });
  const { user } = await res.json();
  return { id: user.id as string, username, cookie: sessionCookie(res) };
}

// ---- WebSocket helpers ----

type Waiter = {
  matches: (event: ServerEvent) => boolean;
  resolve: (event: ServerEvent) => void;
};

// Events are buffered from the moment the socket is created. The snapshot
// arrives straight after the handshake, before a test could attach a listener.
type Client = { ws: WebSocket; events: ServerEvent[]; waiters: Waiter[] };

type ConnectOptions = {
  cookie?: string;
  origin?: string | null;
  path?: string;
};

function dial({ cookie, origin, path = '/ws' }: ConnectOptions): Client {
  const headers: Record<string, string> = {};
  if (cookie) headers.Cookie = cookie;
  if (origin !== null) headers.Origin = origin ?? `http://${host}`;

  const client: Client = {
    ws: new WebSocket(`ws://${host}${path}`, { headers }),
    events: [],
    waiters: [],
  };
  client.ws.on('message', (data) => {
    const event = JSON.parse(data.toString()) as ServerEvent;
    const index = client.waiters.findIndex((w) => w.matches(event));
    if (index === -1) {
      client.events.push(event);
      return;
    }
    client.waiters.splice(index, 1)[0]!.resolve(event);
  });
  // A refused handshake also emits 'error'; the tests assert on the status.
  client.ws.on('error', () => {});
  clients.push(client);
  return client;
}

function connect(options: ConnectOptions): Promise<Client> {
  const client = dial(options);
  return new Promise((resolve, reject) => {
    client.ws.once('open', () => resolve(client));
    client.ws.once('unexpected-response', (_req, res) =>
      reject(new Error(`upgrade refused with ${res.statusCode}`)),
    );
  });
}

// Resolves with the HTTP status of a handshake the server refused.
function refusal(options: ConnectOptions): Promise<number> {
  const { ws } = dial(options);
  return new Promise((resolve, reject) => {
    ws.once('unexpected-response', (_req, res) => resolve(res.statusCode!));
    ws.once('open', () => reject(new Error('socket opened')));
  });
}

// Takes the next event of this type off the client, waiting if it has not
// arrived yet. `where` narrows it further, e.g. to presence of one user.
function nextEvent<T extends ServerEvent['type']>(
  client: Client,
  type: T,
  where: (event: Extract<ServerEvent, { type: T }>) => boolean = () => true,
): Promise<Extract<ServerEvent, { type: T }>> {
  type Wanted = Extract<ServerEvent, { type: T }>;
  const matches = (event: ServerEvent) =>
    event.type === type && where(event as Wanted);

  const index = client.events.findIndex(matches);
  if (index !== -1) {
    return Promise.resolve(client.events.splice(index, 1)[0] as Wanted);
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () =>
        reject(new Error(`no "${type}" event within ${EVENT_TIMEOUT_MS}ms`)),
      EVENT_TIMEOUT_MS,
    );
    client.waiters.push({
      matches,
      resolve: (event) => {
        clearTimeout(timer);
        resolve(event as Wanted);
      },
    });
  });
}

const presenceOf = (client: Client, userId: string) =>
  nextEvent(client, 'presence', (event) => event.userId === userId);

// The server answers frames in order, so once the reply to this bad frame is
// back, everything it sent to this socket earlier has arrived too. That lets
// a test assert an event did NOT come, without sleeping.
async function drain(client: Client): Promise<void> {
  client.ws.send('{drain');
  await nextEvent(client, 'error', (event) => event.code === 'invalid_json');
}

function unreadPresenceOf(client: Client, userId: string): Presence[] {
  const unread: Presence[] = [];
  for (const event of client.events) {
    if (event.type === 'presence' && event.userId === userId) {
      unread.push(event);
    }
  }
  return unread;
}

function close(client: Client): Promise<void> {
  const { ws } = client;
  return new Promise((resolve) => {
    if (ws.readyState === ws.CLOSED) return resolve();
    ws.once('close', () => resolve());
    if (ws.readyState === ws.OPEN) ws.close();
    else ws.terminate();
  });
}

function closeCode(client: Client): Promise<{ code: number; reason: string }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`socket not closed within ${EVENT_TIMEOUT_MS}ms`)),
      EVENT_TIMEOUT_MS,
    );
    client.ws.once('close', (code, reason) => {
      clearTimeout(timer);
      resolve({ code, reason: reason.toString() });
    });
  });
}

// The client can see its socket close slightly before the server has
// processed that close, so wait on the server's own view of the user.
function serverSocketCount(userId: string, count: number): Promise<void> {
  return vi.waitFor(() => expect(socketsOf(userId).size).toBe(count));
}

// ---- The upgrade ----

test('an upgrade with no cookie is refused with 401', async () => {
  expect(await refusal({})).toBe(401);
  expect(await refusal({ cookie: `${SESSION_COOKIE_NAME}=nope` })).toBe(401);
});

test('an upgrade with a wrong or missing Origin is refused with 403', async () => {
  const { cookie } = await registerUser();
  expect(await refusal({ cookie, origin: 'http://evil.example' })).toBe(403);
  expect(await refusal({ cookie, origin: `http://${host}.evil.example` })).toBe(
    403,
  );
  expect(await refusal({ cookie, origin: 'not a url' })).toBe(403);
  expect(await refusal({ cookie, origin: null })).toBe(403);
});

test('an upgrade on a path other than /ws is refused with 404', async () => {
  const { cookie } = await registerUser();
  expect(await refusal({ cookie, path: '/elsewhere' })).toBe(404);
});

test('a valid upgrade opens', async () => {
  const { cookie } = await registerUser();
  const client = await connect({ cookie });
  expect(client.ws.readyState).toBe(client.ws.OPEN);
});

// ---- Presence ----

test('a newcomer is announced, and is told who is already online', async () => {
  const a = await registerUser();
  const b = await registerUser();
  const socketA = await connect({ cookie: a.cookie });
  const socketB = await connect({ cookie: b.cookie });

  expect(await presenceOf(socketA, b.id)).toEqual({
    type: 'presence',
    userId: b.id,
    isOnline: true,
  });
  expect(await presenceOf(socketB, a.id)).toEqual({
    type: 'presence',
    userId: a.id,
    isOnline: true,
  });

  // Nobody is told about themselves.
  await drain(socketA);
  await drain(socketB);
  expect(unreadPresenceOf(socketA, a.id)).toEqual([]);
  expect(unreadPresenceOf(socketB, b.id)).toEqual([]);
});

test('only the first and the last socket of a user change presence', async () => {
  const watcher = await registerUser();
  const subject = await registerUser();
  const watching = await connect({ cookie: watcher.cookie });

  const first = await connect({ cookie: subject.cookie });
  expect(await presenceOf(watching, subject.id)).toMatchObject({
    isOnline: true,
  });

  // A second socket: no second "online".
  const second = await connect({ cookie: subject.cookie });
  await serverSocketCount(subject.id, 2);
  await drain(watching);
  expect(unreadPresenceOf(watching, subject.id)).toEqual([]);

  // One of two closes: no "offline".
  await close(first);
  await serverSocketCount(subject.id, 1);
  await drain(watching);
  expect(unreadPresenceOf(watching, subject.id)).toEqual([]);

  // The last one closes: "offline", exactly once.
  await close(second);
  expect(await presenceOf(watching, subject.id)).toEqual({
    type: 'presence',
    userId: subject.id,
    isOnline: false,
  });
  await serverSocketCount(subject.id, 0);
  await drain(watching);
  expect(unreadPresenceOf(watching, subject.id)).toEqual([]);
});

test('a second tab of the same user also gets the snapshot', async () => {
  const a = await registerUser();
  const b = await registerUser();
  await connect({ cookie: a.cookie });
  await connect({ cookie: b.cookie });
  const secondTab = await connect({ cookie: b.cookie });
  expect(await presenceOf(secondTab, a.id)).toMatchObject({ isOnline: true });
});

// ---- Frames ----

test('invalid JSON gets an error and the socket stays open', async () => {
  const { cookie } = await registerUser();
  const client = await connect({ cookie });
  client.ws.send('{not json');
  expect(await nextEvent(client, 'error')).toEqual({
    type: 'error',
    code: 'invalid_json',
    detail: expect.any(String),
  });
  expect(client.ws.readyState).toBe(client.ws.OPEN);
});

test('an unknown type gets an error and the socket stays open', async () => {
  const { cookie } = await registerUser();
  const client = await connect({ cookie });
  client.ws.send(JSON.stringify({ type: 'message.delete' }));
  expect(await nextEvent(client, 'error')).toEqual({
    type: 'error',
    code: 'unknown_type',
    detail: expect.any(String),
  });
  expect(client.ws.readyState).toBe(client.ws.OPEN);
});

test('a malformed message.send error names the message', async () => {
  const { cookie } = await registerUser();
  const client = await connect({ cookie });
  const clientMessageId = '3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b';
  client.ws.send(JSON.stringify({ type: 'message.send', clientMessageId }));
  expect(await nextEvent(client, 'error')).toEqual({
    type: 'error',
    code: 'invalid_payload',
    detail: expect.any(String),
    clientMessageId,
  });
});

test('a frame over the size limit closes the connection', async () => {
  const { cookie } = await registerUser();
  const client = await connect({ cookie });
  const closing = closeCode(client);
  client.ws.send('x'.repeat(MAX_FRAME_BYTES + 1));
  // 1009 is the WebSocket close code for "message too big".
  expect((await closing).code).toBe(1009);
});

// ---- Logout ----

test('logout closes that session with 4001 and leaves other sessions open', async () => {
  const watcher = await registerUser();
  const user = await registerUser();
  const login = await postJson('/api/login', {
    username: user.username,
    password: PASSWORD,
  });
  const otherCookie = sessionCookie(login);

  const watching = await connect({ cookie: watcher.cookie });
  const signedOut = await connect({ cookie: user.cookie });
  const sameSessionTab = await connect({ cookie: user.cookie });
  const otherSession = await connect({ cookie: otherCookie });

  const closings = [closeCode(signedOut), closeCode(sameSessionTab)];
  const res = await postJson('/api/logout', undefined, user.cookie);
  expect(res.status).toBe(204);
  expect(await Promise.all(closings)).toEqual([
    { code: 4001, reason: 'Signed out' },
    { code: 4001, reason: 'Signed out' },
  ]);

  // The other session still works, so the user never went offline.
  await serverSocketCount(user.id, 1);
  await drain(otherSession);
  expect(otherSession.ws.readyState).toBe(otherSession.ws.OPEN);
  await drain(watching);
  expect(
    unreadPresenceOf(watching, user.id).filter((event) => !event.isOnline),
  ).toEqual([]);

  // The signed-out cookie can no longer open a socket.
  expect(await refusal({ cookie: user.cookie })).toBe(401);
});

test('logout without any open socket still succeeds', async () => {
  const user = await registerUser();
  const res = await postJson('/api/logout', undefined, user.cookie);
  expect(res.status).toBe(204);
});
