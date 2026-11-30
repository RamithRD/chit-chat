import { randomUUID } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import {
  HISTORY_DEFAULT_LIMIT,
  HISTORY_MAX_LIMIT,
  type Contact,
  type Message,
} from '@chitchat/shared';
import { pool } from '../db/pool.js';
import { markRead, saveMessage } from '../realtime/messageService.js';
import {
  close,
  connect,
  getJson,
  registerUser,
  serverSocketCount,
  useTestServer,
} from '../test/realtime.js';

useTestServer();

// Messages are written through the service rather than over a socket: these
// tests are about reading, and it keeps them clear of the send rate limit.
async function send(senderId: string, recipientId: string, content = 'hi') {
  const saved = await saveMessage(senderId, {
    clientMessageId: randomUUID(),
    recipientId,
    content,
  });
  if (!saved.ok) throw new Error(`save failed: ${saved.code}`);
  return saved.message;
}

async function sendMany(senderId: string, recipientId: string, n: number) {
  await pool.query(
    `insert into messages (sender_id, recipient_id, client_message_id, content)
     select $1, $2, gen_random_uuid(), 'bulk ' || n
       from generate_series(1, $3::int) as n`,
    [senderId, recipientId, n],
  );
}

async function contactsOf(cookie: string): Promise<Contact[]> {
  const res = await getJson('/api/users', cookie);
  expect(res.status).toBe(200);
  return (await res.json()).users;
}

// The list holds every user in the database, including other tests' users,
// so each test looks up the ones it created.
function find(contacts: Contact[], userId: string): Contact {
  const contact = contacts.find((c) => c.id === userId);
  if (!contact) throw new Error(`user ${userId} is not in the list`);
  return contact;
}

async function history(cookie: string, userId: string, query = '') {
  const res = await getJson(
    `/api/conversations/${userId}/messages${query}`,
    cookie,
  );
  expect(res.status).toBe(200);
  return (await res.json()) as { messages: Message[]; hasMore: boolean };
}

const ids = (messages: Message[]) => messages.map((m) => m.id);

describe('GET /api/users', () => {
  test('requires a session', async () => {
    const res = await getJson('/api/users');
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: 'unauthenticated' });
  });

  test('lists other users with exactly the Contact fields, and not the caller', async () => {
    const [me, other] = [await registerUser(), await registerUser()];
    const contacts = await contactsOf(me.cookie);

    expect(find(contacts, other.id)).toEqual({
      id: other.id,
      username: other.username,
      isOnline: false,
      unreadCount: 0,
    });
    expect(contacts.some((c) => c.id === me.id)).toBe(false);
  });

  test('is ordered by username', async () => {
    const me = await registerUser();
    const others = [
      await registerUser(),
      await registerUser(),
      await registerUser(),
      await registerUser(),
    ];
    const otherIds = new Set(others.map((user) => user.id));

    const contacts = await contactsOf(me.cookie);
    const mine = contacts.filter((c) => otherIds.has(c.id));
    const expected = others.map((user) => user.username).sort();
    expect(mine.map((c) => c.username)).toEqual(expected);
  });

  test('unreadCount follows zero, some and all messages read', async () => {
    const [me, sender] = [await registerUser(), await registerUser()];
    const unread = async () =>
      find(await contactsOf(me.cookie), sender.id).unreadCount;

    expect(await unread()).toBe(0);

    const first = await send(sender.id, me.id);
    await send(sender.id, me.id);
    const third = await send(sender.id, me.id);
    expect(await unread()).toBe(3);

    await markRead(me.id, sender.id, first.id);
    expect(await unread()).toBe(2);

    await markRead(me.id, sender.id, third.id);
    expect(await unread()).toBe(0);
  });

  test('unreadCount only counts messages from that user to the caller', async () => {
    const [me, a, b] = [
      await registerUser(),
      await registerUser(),
      await registerUser(),
    ];
    await send(a.id, me.id);
    await send(a.id, me.id);
    await send(b.id, me.id);
    // Neither of these is unread mail for the caller.
    await send(me.id, a.id);
    await send(a.id, b.id);

    const contacts = await contactsOf(me.cookie);
    expect(find(contacts, a.id).unreadCount).toBe(2);
    expect(find(contacts, b.id).unreadCount).toBe(1);
    // From A's side, the one message from the caller is unread.
    expect(find(await contactsOf(a.cookie), me.id).unreadCount).toBe(1);
  });

  test('isOnline is true only while the user has an open socket', async () => {
    const [me, online, offline] = [
      await registerUser(),
      await registerUser(),
      await registerUser(),
    ];
    const socket = await connect({ cookie: online.cookie });

    let contacts = await contactsOf(me.cookie);
    expect(find(contacts, online.id).isOnline).toBe(true);
    expect(find(contacts, offline.id).isOnline).toBe(false);

    await close(socket);
    await serverSocketCount(online.id, 0);
    contacts = await contactsOf(me.cookie);
    expect(find(contacts, online.id).isOnline).toBe(false);
  });
});

describe('GET /api/conversations/:userId/messages', () => {
  test('requires a session', async () => {
    const other = await registerUser();
    const res = await getJson(`/api/conversations/${other.id}/messages`);
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: 'unauthenticated' });
  });

  test('returns both directions of the chat in id order, as Messages', async () => {
    const [a, b] = [await registerUser(), await registerUser()];
    const one = await send(a.id, b.id, 'one');
    const two = await send(b.id, a.id, 'two');
    const three = await send(a.id, b.id, 'three');

    const fromA = await history(a.cookie, b.id);
    expect(fromA).toEqual({ messages: [one, two, three], hasMore: false });
    // The same chat, whichever of the two asks.
    expect(await history(b.cookie, a.id)).toEqual(fromA);
  });

  test("a third user's messages never appear", async () => {
    const [a, b, c] = [
      await registerUser(),
      await registerUser(),
      await registerUser(),
    ];
    const ours = await send(a.id, b.id);
    await send(a.id, c.id);
    await send(c.id, a.id);
    await send(b.id, c.id);
    await send(c.id, b.id);

    expect(ids((await history(a.cookie, b.id)).messages)).toEqual([ours.id]);
    // And the third user cannot read the chat they are not part of.
    const theirs = await history(c.cookie, a.id);
    expect(theirs.messages.every((m) => m.id !== ours.id)).toBe(true);
  });

  test('an empty chat returns an empty list', async () => {
    const [a, b] = [await registerUser(), await registerUser()];
    expect(await history(a.cookie, b.id)).toEqual({
      messages: [],
      hasMore: false,
    });
  });

  test('limit returns the most recent messages, oldest first', async () => {
    const [a, b] = [await registerUser(), await registerUser()];
    const sent: Message[] = [];
    for (let i = 0; i < 5; i++) sent.push(await send(a.id, b.id, `m${i}`));

    const page = await history(a.cookie, b.id, '?limit=2');
    expect(page).toEqual({ messages: [sent[3], sent[4]], hasMore: true });

    // Exactly as many as there are is not "more".
    const all = await history(a.cookie, b.id, '?limit=5');
    expect(all).toEqual({ messages: sent, hasMore: false });
  });

  test('beforeMessageId pages backwards with the right hasMore', async () => {
    const [a, b] = [await registerUser(), await registerUser()];
    const sent: Message[] = [];
    for (let i = 0; i < 5; i++) sent.push(await send(a.id, b.id, `m${i}`));

    const newest = await history(a.cookie, b.id, '?limit=2');
    expect(ids(newest.messages)).toEqual([sent[3]!.id, sent[4]!.id]);
    expect(newest.hasMore).toBe(true);

    const middle = await history(
      a.cookie,
      b.id,
      `?limit=2&beforeMessageId=${newest.messages[0]!.id}`,
    );
    expect(ids(middle.messages)).toEqual([sent[1]!.id, sent[2]!.id]);
    expect(middle.hasMore).toBe(true);

    const oldest = await history(
      a.cookie,
      b.id,
      `?limit=2&beforeMessageId=${middle.messages[0]!.id}`,
    );
    expect(ids(oldest.messages)).toEqual([sent[0]!.id]);
    expect(oldest.hasMore).toBe(false);

    const nothing = await history(
      a.cookie,
      b.id,
      `?beforeMessageId=${sent[0]!.id}`,
    );
    expect(nothing).toEqual({ messages: [], hasMore: false });
  });

  test('the default limit applies, and a larger limit is capped', async () => {
    const [a, b] = [await registerUser(), await registerUser()];
    await sendMany(a.id, b.id, HISTORY_MAX_LIMIT + 5);

    const byDefault = await history(a.cookie, b.id);
    expect(byDefault.messages).toHaveLength(HISTORY_DEFAULT_LIMIT);
    expect(byDefault.hasMore).toBe(true);

    const capped = await history(a.cookie, b.id, '?limit=5000');
    expect(capped.messages).toHaveLength(HISTORY_MAX_LIMIT);
    expect(capped.hasMore).toBe(true);
    // Still the most recent ones, in ascending order.
    const numeric = capped.messages.map((m) => BigInt(m.id));
    expect(numeric).toEqual([...numeric].sort((x, y) => (x < y ? -1 : 1)));
    expect(capped.messages.at(-1)!.content).toBe(
      `bulk ${HISTORY_MAX_LIMIT + 5}`,
    );
  });

  test('a bad userId, limit or beforeMessageId is 400 invalid_input', async () => {
    const [a, b] = [await registerUser(), await registerUser()];
    const paths = [
      '/api/conversations/abc/messages',
      '/api/conversations/-1/messages',
      '/api/conversations/1.5/messages',
      // Larger than the id column can hold.
      '/api/conversations/99999999999999999999/messages',
      '/api/conversations/9999999999999999999/messages',
      // The caller's own id.
      `/api/conversations/${a.id}/messages`,
      `/api/conversations/${b.id}/messages?limit=0`,
      `/api/conversations/${b.id}/messages?limit=-5`,
      `/api/conversations/${b.id}/messages?limit=ten`,
      `/api/conversations/${b.id}/messages?limit=2.5`,
      `/api/conversations/${b.id}/messages?limit=`,
      `/api/conversations/${b.id}/messages?limit=1&limit=2`,
      `/api/conversations/${b.id}/messages?beforeMessageId=abc`,
      `/api/conversations/${b.id}/messages?beforeMessageId=`,
      `/api/conversations/${b.id}/messages?beforeMessageId=9999999999999999999`,
    ];
    for (const path of paths) {
      const res = await getJson(path, a.cookie);
      expect(res.status, path).toBe(400);
      expect(await res.json(), path).toEqual({
        code: 'invalid_input',
        detail: expect.any(String),
      });
    }
  });

  test('a user that does not exist is 404 not_found', async () => {
    const a = await registerUser();
    for (const userId of ['999999999999', '0']) {
      const res = await getJson(
        `/api/conversations/${userId}/messages`,
        a.cookie,
      );
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({
        code: 'not_found',
        detail: expect.any(String),
      });
    }
  });
});
