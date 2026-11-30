import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, describe, expect, test } from 'vitest';
import { SYNC_BATCH_SIZE } from '@chitchat/shared';
import { pool } from '../db/pool.js';
import {
  markDelivered,
  markRead,
  messagesAfter,
  saveMessage,
} from './messageService.js';

afterAll(() => pool.end());

// Rows are inserted directly: these tests are about the SQL, and going
// through registration would hash a password for every user.
async function createUser(): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into users (username, password_hash)
     values ($1, 'not-a-real-hash')
     returning id::text as id`,
    [`u_${randomBytes(6).toString('hex')}`],
  );
  return rows[0]!.id;
}

async function send(senderId: string, recipientId: string, content = 'hi') {
  const saved = await saveMessage(senderId, {
    clientMessageId: randomUUID(),
    recipientId,
    content,
  });
  if (!saved.ok) throw new Error(`save failed: ${saved.code}`);
  return saved.message;
}

async function timestamps(messageId: string) {
  const { rows } = await pool.query<{
    delivered_at: Date | null;
    read_at: Date | null;
  }>('select delivered_at, read_at from messages where id = $1', [messageId]);
  return {
    deliveredAt: rows[0]!.delivered_at?.toISOString() ?? null,
    readAt: rows[0]!.read_at?.toISOString() ?? null,
  };
}

async function insertMany(senderId: string, recipientId: string, n: number) {
  await pool.query(
    `insert into messages (sender_id, recipient_id, client_message_id, content)
     select $1, $2, gen_random_uuid(), 'bulk ' || n
       from generate_series(1, $3::int) as n`,
    [senderId, recipientId, n],
  );
}

describe('saveMessage', () => {
  test('saves a new message and returns it as a Message', async () => {
    const [a, b] = [await createUser(), await createUser()];
    const clientMessageId = randomUUID();
    const saved = await saveMessage(a, {
      clientMessageId,
      recipientId: b,
      content: 'hello',
    });
    expect(saved).toEqual({
      ok: true,
      isNew: true,
      message: {
        id: expect.stringMatching(/^\d+$/),
        senderId: a,
        recipientId: b,
        content: 'hello',
        createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/),
        deliveredAt: null,
        readAt: null,
      },
    });
  });

  test('a resend returns the original row and saves nothing', async () => {
    const [a, b] = [await createUser(), await createUser()];
    const input = {
      clientMessageId: randomUUID(),
      recipientId: b,
      content: 'x',
    };
    const first = await saveMessage(a, input);
    const second = await saveMessage(a, input);
    expect(first).toMatchObject({ ok: true, isNew: true });
    expect(second).toEqual({ ...first, isNew: false });

    const { rows } = await pool.query(
      'select 1 from messages where sender_id = $1',
      [a],
    );
    expect(rows).toHaveLength(1);
  });

  test('a resend with different content still returns the original', async () => {
    const [a, b, c] = [
      await createUser(),
      await createUser(),
      await createUser(),
    ];
    const clientMessageId = randomUUID();
    const first = await saveMessage(a, {
      clientMessageId,
      recipientId: b,
      content: 'original',
    });
    const second = await saveMessage(a, {
      clientMessageId,
      recipientId: c,
      content: 'changed',
    });
    expect(second).toEqual({ ...first, isNew: false });
  });

  test('simultaneous copies of one send save one row', async () => {
    const [a, b] = [await createUser(), await createUser()];
    const input = {
      clientMessageId: randomUUID(),
      recipientId: b,
      content: 'x',
    };
    const results = await Promise.all([
      saveMessage(a, input),
      saveMessage(a, input),
      saveMessage(a, input),
    ]);
    const isNew = results.map((r) => (r.ok ? r.isNew : null));
    expect(isNew.filter((value) => value === true)).toHaveLength(1);
    expect(isNew.filter((value) => value === false)).toHaveLength(2);
    const ids = results.map((r) => (r.ok ? r.message.id : null));
    expect(new Set(ids).size).toBe(1);
  });

  test('two senders may use the same clientMessageId', async () => {
    const [a, b, c] = [
      await createUser(),
      await createUser(),
      await createUser(),
    ];
    const clientMessageId = randomUUID();
    const input = { clientMessageId, recipientId: c, content: 'x' };
    expect(await saveMessage(a, input)).toMatchObject({ isNew: true });
    expect(await saveMessage(b, input)).toMatchObject({ isNew: true });
  });

  test('sending to yourself is invalid_recipient', async () => {
    const a = await createUser();
    const saved = await saveMessage(a, {
      clientMessageId: randomUUID(),
      recipientId: a,
      content: 'x',
    });
    expect(saved).toMatchObject({ ok: false, code: 'invalid_recipient' });
  });

  test('an unknown recipient is invalid_recipient', async () => {
    const a = await createUser();
    // The second id is larger than the column can hold.
    for (const recipientId of ['999999999999', '9999999999999999999']) {
      const saved = await saveMessage(a, {
        clientMessageId: randomUUID(),
        recipientId,
        content: 'x',
      });
      expect(saved, recipientId).toMatchObject({
        ok: false,
        code: 'invalid_recipient',
      });
    }
  });

  test('content Postgres cannot store is invalid_content', async () => {
    const [a, b] = [await createUser(), await createUser()];
    const saved = await saveMessage(a, {
      clientMessageId: randomUUID(),
      recipientId: b,
      content: 'before\u0000after',
    });
    expect(saved).toMatchObject({ ok: false, code: 'invalid_content' });
  });
});

describe('markDelivered', () => {
  test('stamps messages up to the id and returns what changed', async () => {
    const [a, b] = [await createUser(), await createUser()];
    const first = await send(a, b);
    const second = await send(a, b);
    const third = await send(a, b);

    const change = await markDelivered(b, a, second.id);
    expect(change).toEqual({
      upToMessageId: second.id,
      timestamp: expect.any(String),
    });
    const timestamp = change!.timestamp;
    expect(await timestamps(first.id)).toEqual({
      deliveredAt: timestamp,
      readAt: null,
    });
    expect((await timestamps(second.id)).deliveredAt).toBe(timestamp);
    expect((await timestamps(third.id)).deliveredAt).toBeNull();
  });

  test('a repeat changes nothing and returns null', async () => {
    const [a, b] = [await createUser(), await createUser()];
    const message = await send(a, b);
    const change = await markDelivered(b, a, message.id);
    expect(await markDelivered(b, a, message.id)).toBeNull();
    expect((await timestamps(message.id)).deliveredAt).toBe(change!.timestamp);
  });

  test('only the recipient can mark a message', async () => {
    const [a, b, c] = [
      await createUser(),
      await createUser(),
      await createUser(),
    ];
    const message = await send(a, b);
    // A stranger, the sender, and the recipient naming the wrong sender.
    expect(await markDelivered(c, a, message.id)).toBeNull();
    expect(await markDelivered(a, b, message.id)).toBeNull();
    expect(await markDelivered(b, c, message.id)).toBeNull();
    expect((await timestamps(message.id)).deliveredAt).toBeNull();
  });

  test('an id far above any real message reports the real highest id', async () => {
    const [a, b] = [await createUser(), await createUser()];
    await send(a, b);
    const last = await send(a, b);
    const change = await markDelivered(b, a, '9000000000000000000');
    expect(change!.upToMessageId).toBe(last.id);
  });

  test('a second call reports only the messages it newly changed', async () => {
    const [a, b] = [await createUser(), await createUser()];
    const first = await send(a, b);
    const second = await send(a, b);
    expect((await markDelivered(b, a, first.id))!.upToMessageId).toBe(first.id);
    expect((await markDelivered(b, a, second.id))!.upToMessageId).toBe(
      second.id,
    );
  });

  test('messages in the other direction are left alone', async () => {
    const [a, b] = [await createUser(), await createUser()];
    const fromA = await send(a, b);
    const fromB = await send(b, a);
    await markDelivered(b, a, fromB.id);
    expect((await timestamps(fromA.id)).deliveredAt).not.toBeNull();
    expect((await timestamps(fromB.id)).deliveredAt).toBeNull();
  });
});

describe('markRead', () => {
  test('without a prior delivered it sets both timestamps', async () => {
    const [a, b] = [await createUser(), await createUser()];
    const message = await send(a, b);
    const change = await markRead(b, a, message.id);
    expect(change!.upToMessageId).toBe(message.id);
    expect(await timestamps(message.id)).toEqual({
      deliveredAt: change!.timestamp,
      readAt: change!.timestamp,
    });
  });

  test('an id far above any real message reports the real highest id', async () => {
    const [a, b] = [await createUser(), await createUser()];
    await send(a, b);
    const last = await send(a, b);
    const change = await markRead(b, a, '9000000000000000000');
    expect(change!.upToMessageId).toBe(last.id);
  });

  test('it keeps an earlier delivered timestamp', async () => {
    const [a, b] = [await createUser(), await createUser()];
    const message = await send(a, b);
    const delivered = await markDelivered(b, a, message.id);
    const read = await markRead(b, a, message.id);
    expect(await timestamps(message.id)).toEqual({
      deliveredAt: delivered!.timestamp,
      readAt: read!.timestamp,
    });
  });

  test('a repeat returns null, and so does delivered after read', async () => {
    const [a, b] = [await createUser(), await createUser()];
    const message = await send(a, b);
    await markRead(b, a, message.id);
    expect(await markRead(b, a, message.id)).toBeNull();
    expect(await markDelivered(b, a, message.id)).toBeNull();
  });

  test('only the recipient can mark a message', async () => {
    const [a, b, c] = [
      await createUser(),
      await createUser(),
      await createUser(),
    ];
    const message = await send(a, b);
    expect(await markRead(c, a, message.id)).toBeNull();
    expect(await markRead(a, b, message.id)).toBeNull();
    expect(await timestamps(message.id)).toEqual({
      deliveredAt: null,
      readAt: null,
    });
  });
});

describe('messagesAfter', () => {
  test('returns sent and received messages in id order, and nobody else’s', async () => {
    const [a, b, c] = [
      await createUser(),
      await createUser(),
      await createUser(),
    ];
    const one = await send(a, b, 'one');
    await send(b, c, 'not for a');
    const two = await send(b, a, 'two');
    const three = await send(c, a, 'three');

    const { messages, hasMore } = await messagesAfter(a, '0');
    expect(messages).toEqual([one, two, three]);
    expect(hasMore).toBe(false);
  });

  test('returns only messages after the given id', async () => {
    const [a, b] = [await createUser(), await createUser()];
    const one = await send(a, b);
    const two = await send(a, b);
    expect((await messagesAfter(b, one.id)).messages).toEqual([two]);
    expect((await messagesAfter(b, two.id)).messages).toEqual([]);
  });

  test('exactly one batch is not "more"', async () => {
    const [a, b] = [await createUser(), await createUser()];
    await insertMany(a, b, SYNC_BATCH_SIZE);
    const { messages, hasMore } = await messagesAfter(b, '0');
    expect(messages).toHaveLength(SYNC_BATCH_SIZE);
    expect(hasMore).toBe(false);
  });

  test('one over a batch is cut to the batch, with hasMore', async () => {
    const [a, b] = [await createUser(), await createUser()];
    await insertMany(a, b, SYNC_BATCH_SIZE + 1);
    const first = await messagesAfter(b, '0');
    expect(first.messages).toHaveLength(SYNC_BATCH_SIZE);
    expect(first.hasMore).toBe(true);

    const lastId = first.messages.at(-1)!.id;
    const second = await messagesAfter(b, lastId);
    expect(second.messages).toHaveLength(1);
    expect(second.hasMore).toBe(false);
  });
});
