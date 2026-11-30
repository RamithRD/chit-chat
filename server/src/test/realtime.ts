// Helpers for tests that talk to the real server over HTTP and WebSocket.

import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, expect, vi } from 'vitest';
import { WebSocket } from 'ws';
import {
  SESSION_COOKIE_NAME,
  type ClientEvent,
  type Presence,
  type ServerEvent,
} from '@chitchat/shared';
import { createApp } from '../app.js';
import { pool } from '../db/pool.js';
import { attachGateway, closeGateway } from '../realtime/gateway.js';
import { socketsOf } from '../realtime/registry.js';

export const PASSWORD = 'correct horse';
const EVENT_TIMEOUT_MS = 2000;

let server: Server;
let host: string;
const clients: Client[] = [];

// Call once at the top of a test file. Starts the real app with the gateway
// on a free port, closes every socket after each test, and shuts everything
// down at the end so the run exits cleanly.
export function useTestServer(): void {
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
}

export const testHost = () => host;

// ---- HTTP helpers ----

export function sessionCookie(res: Response): string {
  return res.headers
    .getSetCookie()
    .find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`))!
    .split(';')[0]!;
}

export function postJson(path: string, body?: unknown, cookie?: string) {
  return fetch(`http://${host}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export function getJson(path: string, cookie?: string) {
  return fetch(`http://${host}${path}`, {
    headers: cookie ? { Cookie: cookie } : {},
  });
}

// A fresh username per call, so tests do not depend on each other.
export async function registerUser() {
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
export type Client = {
  ws: WebSocket;
  events: ServerEvent[];
  waiters: Waiter[];
};

export type ConnectOptions = {
  cookie?: string;
  origin?: string | null;
  path?: string;
};

export function dial({ cookie, origin, path = '/ws' }: ConnectOptions): Client {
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

export function connect(options: ConnectOptions): Promise<Client> {
  const client = dial(options);
  return new Promise((resolve, reject) => {
    client.ws.once('open', () => resolve(client));
    client.ws.once('unexpected-response', (_req, res) =>
      reject(new Error(`upgrade refused with ${res.statusCode}`)),
    );
  });
}

// Resolves with the HTTP status of a handshake the server refused.
export function refusal(options: ConnectOptions): Promise<number> {
  const { ws } = dial(options);
  return new Promise((resolve, reject) => {
    ws.once('unexpected-response', (_req, res) => resolve(res.statusCode!));
    ws.once('open', () => reject(new Error('socket opened')));
  });
}

// Takes the next event of this type off the client, waiting if it has not
// arrived yet. `where` narrows it further, e.g. to presence of one user.
export function nextEvent<T extends ServerEvent['type']>(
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

export const presenceOf = (client: Client, userId: string) =>
  nextEvent(client, 'presence', (event) => event.userId === userId);

// The server answers frames in order, so once the reply to this bad frame is
// back, everything it sent to this socket earlier has arrived too. That lets
// a test assert an event did NOT come, without sleeping.
export async function drain(client: Client): Promise<void> {
  client.ws.send('{drain');
  await nextEvent(client, 'error', (event) => event.code === 'invalid_json');
}

export function unreadPresenceOf(client: Client, userId: string): Presence[] {
  const unread: Presence[] = [];
  for (const event of client.events) {
    if (event.type === 'presence' && event.userId === userId) {
      unread.push(event);
    }
  }
  return unread;
}

export function close(client: Client): Promise<void> {
  const { ws } = client;
  return new Promise((resolve) => {
    if (ws.readyState === ws.CLOSED) return resolve();
    ws.once('close', () => resolve());
    if (ws.readyState === ws.OPEN) ws.close();
    else ws.terminate();
  });
}

export function closeCode(
  client: Client,
): Promise<{ code: number; reason: string }> {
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
export function serverSocketCount(
  userId: string,
  count: number,
): Promise<void> {
  return vi.waitFor(() => expect(socketsOf(userId).size).toBe(count));
}

// Events of one type that have arrived and that no test has taken yet. Used
// after drain() to assert that something was NOT sent.
export function unread<T extends ServerEvent['type']>(
  client: Client,
  type: T,
): Extract<ServerEvent, { type: T }>[] {
  const found: Extract<ServerEvent, { type: T }>[] = [];
  for (const event of client.events) {
    if (event.type === type) {
      found.push(event as Extract<ServerEvent, { type: T }>);
    }
  }
  return found;
}

export function sendEvent(client: Client, event: ClientEvent): void {
  client.ws.send(JSON.stringify(event));
}
