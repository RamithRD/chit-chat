import { expect, test } from 'vitest';
import { MAX_FRAME_BYTES, SESSION_COOKIE_NAME } from '@chitchat/shared';
import {
  PASSWORD,
  close,
  closeCode,
  connect,
  drain,
  nextEvent,
  postJson,
  presenceOf,
  refusal,
  registerUser,
  serverSocketCount,
  sessionCookie,
  testHost,
  unreadPresenceOf,
  useTestServer,
} from '../test/realtime.js';

useTestServer();

// ---- The upgrade ----

test('an upgrade with no cookie is refused with 401', async () => {
  expect(await refusal({})).toBe(401);
  expect(await refusal({ cookie: `${SESSION_COOKIE_NAME}=nope` })).toBe(401);
});

test('an upgrade with a wrong or missing Origin is refused with 403', async () => {
  const { cookie } = await registerUser();
  expect(await refusal({ cookie, origin: 'http://evil.example' })).toBe(403);
  expect(
    await refusal({ cookie, origin: `http://${testHost()}.evil.example` }),
  ).toBe(403);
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
