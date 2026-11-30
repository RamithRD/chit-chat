import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { SYNC_BATCH_SIZE, type Message } from '@chitchat/shared';
import { pool } from '../db/pool.js';
import {
  connect,
  drain,
  nextEvent,
  registerUser,
  sendEvent,
  unread,
  useTestServer,
  type Client,
} from '../test/realtime.js';

useTestServer();

type MessageRow = {
  id: string;
  content: string;
  delivered_at: Date | null;
  read_at: Date | null;
};

async function rowsFrom(senderId: string): Promise<MessageRow[]> {
  const { rows } = await pool.query<MessageRow>(
    // Ordered by the bigint column. A bare "order by id" would pick up the
    // text alias above and sort "100" before "99".
    `select id::text as id, content, delivered_at, read_at
       from messages where sender_id = $1 order by messages.id`,
    [senderId],
  );
  return rows;
}

// Sends one message and waits for its ack.
async function sendMessage(from: Client, recipientId: string, content = 'hi') {
  const clientMessageId = randomUUID();
  sendEvent(from, {
    type: 'message.send',
    clientMessageId,
    recipientId,
    content,
  });
  const ack = await nextEvent(
    from,
    'message.ack',
    (event) => event.clientMessageId === clientMessageId,
  );
  return { clientMessageId, ack };
}

const iso = (date: Date | null) => (date ? date.toISOString() : null);

// ---- message.send ----

test('A sends to B: A is acked, B gets the message, and the row exists', async () => {
  const [a, b] = [await registerUser(), await registerUser()];
  const [socketA, socketB] = [
    await connect({ cookie: a.cookie }),
    await connect({ cookie: b.cookie }),
  ];

  const { clientMessageId, ack } = await sendMessage(socketA, b.id, ' hello ');
  const { message } = await nextEvent(socketB, 'message.new');

  expect(message).toEqual({
    id: ack.messageId,
    senderId: a.id,
    recipientId: b.id,
    content: 'hello',
    createdAt: ack.createdAt,
    deliveredAt: null,
    readAt: null,
  });
  expect(ack).toEqual({
    type: 'message.ack',
    clientMessageId,
    messageId: expect.stringMatching(/^\d+$/),
    createdAt: expect.any(String),
  });
  expect(await rowsFrom(a.id)).toMatchObject([
    { id: ack.messageId, content: 'hello' },
  ]);
});

test('the same clientMessageId twice: one row, the same ack, one message.new', async () => {
  const [a, b] = [await registerUser(), await registerUser()];
  const [socketA, socketB] = [
    await connect({ cookie: a.cookie }),
    await connect({ cookie: b.cookie }),
  ];
  const event = {
    type: 'message.send',
    clientMessageId: randomUUID(),
    recipientId: b.id,
    content: 'once',
  } as const;

  sendEvent(socketA, event);
  const first = await nextEvent(socketA, 'message.ack');
  sendEvent(socketA, event);
  const second = await nextEvent(socketA, 'message.ack');

  expect(second).toEqual(first);
  expect(await rowsFrom(a.id)).toHaveLength(1);

  await nextEvent(socketB, 'message.new');
  await drain(socketB);
  expect(unread(socketB, 'message.new')).toEqual([]);
});

test('a resend from a new socket, after a reconnect, gets the original ack', async () => {
  const [a, b] = [await registerUser(), await registerUser()];
  const socketB = await connect({ cookie: b.cookie });
  const before = await connect({ cookie: a.cookie });
  const event = {
    type: 'message.send',
    clientMessageId: randomUUID(),
    recipientId: b.id,
    content: 'once',
  } as const;
  sendEvent(before, event);
  const first = await nextEvent(before, 'message.ack');

  const after = await connect({ cookie: a.cookie });
  sendEvent(after, event);
  expect(await nextEvent(after, 'message.ack')).toEqual(first);

  // Neither the recipient nor the sender's first tab hears about it again.
  await nextEvent(socketB, 'message.new');
  await drain(socketB);
  await drain(before);
  expect(unread(socketB, 'message.new')).toEqual([]);
  expect(unread(before, 'message.new')).toEqual([]);
});

test('a recipient with two sockets receives message.new on both', async () => {
  const [a, b] = [await registerUser(), await registerUser()];
  const socketA = await connect({ cookie: a.cookie });
  const [first, second] = [
    await connect({ cookie: b.cookie }),
    await connect({ cookie: b.cookie }),
  ];

  const { ack } = await sendMessage(socketA, b.id);
  expect((await nextEvent(first, 'message.new')).message.id).toBe(
    ack.messageId,
  );
  expect((await nextEvent(second, 'message.new')).message.id).toBe(
    ack.messageId,
  );
});

test("the sender's other socket gets message.new, the sending socket does not", async () => {
  const [a, b] = [await registerUser(), await registerUser()];
  const [sending, otherTab] = [
    await connect({ cookie: a.cookie }),
    await connect({ cookie: a.cookie }),
  ];

  const { ack } = await sendMessage(sending, b.id);
  expect((await nextEvent(otherTab, 'message.new')).message.id).toBe(
    ack.messageId,
  );

  await drain(sending);
  await drain(otherTab);
  expect(unread(sending, 'message.new')).toEqual([]);
  expect(unread(otherTab, 'message.ack')).toEqual([]);
});

test('an unknown recipient and sending to yourself are invalid_recipient', async () => {
  const a = await registerUser();
  const socketA = await connect({ cookie: a.cookie });

  for (const recipientId of ['999999999999', a.id]) {
    const clientMessageId = randomUUID();
    sendEvent(socketA, {
      type: 'message.send',
      clientMessageId,
      recipientId,
      content: 'x',
    });
    expect(await nextEvent(socketA, 'error')).toEqual({
      type: 'error',
      code: 'invalid_recipient',
      detail: expect.any(String),
      clientMessageId,
    });
  }
  expect(await rowsFrom(a.id)).toEqual([]);
});

test('a burst of sends is saved in the order it was sent', async () => {
  const [a, b] = [await registerUser(), await registerUser()];
  const socketA = await connect({ cookie: a.cookie });
  const contents = Array.from({ length: 15 }, (_, i) => `message ${i}`);

  // Nothing is awaited between sends, as when a tab resends after a reconnect.
  for (const content of contents) {
    sendEvent(socketA, {
      type: 'message.send',
      clientMessageId: randomUUID(),
      recipientId: b.id,
      content,
    });
  }
  for (let i = 0; i < contents.length; i++) {
    await nextEvent(socketA, 'message.ack');
  }
  const saved = await rowsFrom(a.id);
  expect(saved.map((row) => row.content)).toEqual(contents);
});

test('the 21st send inside 10 seconds is rate_limited', async () => {
  const [a, b] = [await registerUser(), await registerUser()];
  const socketA = await connect({ cookie: a.cookie });

  const ids = Array.from({ length: 21 }, () => randomUUID());
  for (const clientMessageId of ids) {
    sendEvent(socketA, {
      type: 'message.send',
      clientMessageId,
      recipientId: b.id,
      content: 'x',
    });
  }
  for (const clientMessageId of ids.slice(0, 20)) {
    const ack = await nextEvent(socketA, 'message.ack');
    expect(ack.clientMessageId).toBe(clientMessageId);
  }
  expect(await nextEvent(socketA, 'error')).toEqual({
    type: 'error',
    code: 'rate_limited',
    detail: expect.any(String),
    clientMessageId: ids[20],
  });
  expect(await rowsFrom(a.id)).toHaveLength(20);

  // The limit is per socket: another tab of the same user can still send.
  const otherTab = await connect({ cookie: a.cookie });
  await sendMessage(otherTab, b.id);
});

// ---- message.delivered and message.read ----

test('delivered then read: the sender gets a status for each, and both are stored', async () => {
  const [a, b] = [await registerUser(), await registerUser()];
  const [socketA, socketB] = [
    await connect({ cookie: a.cookie }),
    await connect({ cookie: b.cookie }),
  ];
  const { ack } = await sendMessage(socketA, b.id);
  const upToMessageId = ack.messageId;

  sendEvent(socketB, {
    type: 'message.delivered',
    senderId: a.id,
    upToMessageId,
  });
  const delivered = await nextEvent(socketA, 'message.status');
  expect(delivered).toEqual({
    type: 'message.status',
    senderId: a.id,
    recipientId: b.id,
    upToMessageId,
    status: 'delivered',
    timestamp: expect.any(String),
  });

  sendEvent(socketB, { type: 'message.read', senderId: a.id, upToMessageId });
  const read = await nextEvent(socketA, 'message.status');
  expect(read).toEqual({
    ...delivered,
    status: 'read',
    timestamp: read.timestamp,
  });

  const [row] = await rowsFrom(a.id);
  expect(iso(row!.delivered_at)).toBe(delivered.timestamp);
  expect(iso(row!.read_at)).toBe(read.timestamp);
});

test('an upToMessageId far above any real message: the status carries the real highest id', async () => {
  const [a, b] = [await registerUser(), await registerUser()];
  const [socketA, socketB] = [
    await connect({ cookie: a.cookie }),
    await connect({ cookie: b.cookie }),
  ];
  await sendMessage(socketA, b.id);
  const last = await sendMessage(socketA, b.id);
  const farAbove = '9000000000000000000';

  sendEvent(socketB, {
    type: 'message.delivered',
    senderId: a.id,
    upToMessageId: farAbove,
  });
  const delivered = await nextEvent(socketA, 'message.status');
  expect(delivered.status).toBe('delivered');
  expect(delivered.upToMessageId).toBe(last.ack.messageId);

  sendEvent(socketB, {
    type: 'message.read',
    senderId: a.id,
    upToMessageId: farAbove,
  });
  const read = await nextEvent(socketA, 'message.status');
  expect(read.status).toBe('read');
  expect(read.upToMessageId).toBe(last.ack.messageId);
});

test('read without a prior delivered sets both timestamps', async () => {
  const [a, b] = [await registerUser(), await registerUser()];
  const [socketA, socketB] = [
    await connect({ cookie: a.cookie }),
    await connect({ cookie: b.cookie }),
  ];
  const { ack } = await sendMessage(socketA, b.id);

  sendEvent(socketB, {
    type: 'message.read',
    senderId: a.id,
    upToMessageId: ack.messageId,
  });
  const read = await nextEvent(socketA, 'message.status');
  expect(read.status).toBe('read');

  const [row] = await rowsFrom(a.id);
  expect(iso(row!.delivered_at)).toBe(read.timestamp);
  expect(iso(row!.read_at)).toBe(read.timestamp);

  // One event, not a "delivered" and a "read".
  await drain(socketA);
  expect(unread(socketA, 'message.status')).toEqual([]);
});

test('status goes to the right sockets: read reaches the reader’s other tab, delivered does not', async () => {
  const [a, b] = [await registerUser(), await registerUser()];
  const socketA = await connect({ cookie: a.cookie });
  const [reading, otherTab] = [
    await connect({ cookie: b.cookie }),
    await connect({ cookie: b.cookie }),
  ];
  const { ack } = await sendMessage(socketA, b.id);
  const upToMessageId = ack.messageId;

  sendEvent(reading, {
    type: 'message.delivered',
    senderId: a.id,
    upToMessageId,
  });
  await nextEvent(socketA, 'message.status');
  await drain(reading);
  await drain(otherTab);
  expect(unread(reading, 'message.status')).toEqual([]);
  expect(unread(otherTab, 'message.status')).toEqual([]);

  sendEvent(reading, { type: 'message.read', senderId: a.id, upToMessageId });
  const forSender = await nextEvent(socketA, 'message.status');
  expect(await nextEvent(otherTab, 'message.status')).toEqual(forSender);
  await drain(reading);
  expect(unread(reading, 'message.status')).toEqual([]);
});

test('a repeated delivered or read sends no second status', async () => {
  const [a, b] = [await registerUser(), await registerUser()];
  const [socketA, socketB] = [
    await connect({ cookie: a.cookie }),
    await connect({ cookie: b.cookie }),
  ];
  const { ack } = await sendMessage(socketA, b.id);
  const mark = { senderId: a.id, upToMessageId: ack.messageId };

  sendEvent(socketB, { type: 'message.read', ...mark });
  await nextEvent(socketA, 'message.status');

  sendEvent(socketB, { type: 'message.read', ...mark });
  sendEvent(socketB, { type: 'message.delivered', ...mark });
  // B's frames are handled in order, so both are done once this returns.
  await drain(socketB);
  await drain(socketA);
  expect(unread(socketA, 'message.status')).toEqual([]);
});

test('only the recipient can mark a message: nothing changes, no status is sent', async () => {
  const [a, b, c] = [
    await registerUser(),
    await registerUser(),
    await registerUser(),
  ];
  const [socketA, socketB, socketC] = [
    await connect({ cookie: a.cookie }),
    await connect({ cookie: b.cookie }),
    await connect({ cookie: c.cookie }),
  ];
  const { ack } = await sendMessage(socketA, b.id);
  const upToMessageId = ack.messageId;

  // A stranger claims A's messages reached them.
  sendEvent(socketC, {
    type: 'message.delivered',
    senderId: a.id,
    upToMessageId,
  });
  sendEvent(socketC, { type: 'message.read', senderId: a.id, upToMessageId });
  // The sender tries to mark their own message, naming the recipient.
  sendEvent(socketA, {
    type: 'message.delivered',
    senderId: b.id,
    upToMessageId,
  });
  sendEvent(socketA, { type: 'message.read', senderId: b.id, upToMessageId });

  await drain(socketC);
  await drain(socketA);
  await drain(socketB);
  expect(unread(socketA, 'message.status')).toEqual([]);
  expect(unread(socketB, 'message.status')).toEqual([]);
  expect(unread(socketC, 'message.status')).toEqual([]);
  expect(await rowsFrom(a.id)).toMatchObject([
    { delivered_at: null, read_at: null },
  ]);
});

// ---- typing ----

test('typing reaches the recipient with the sender’s real id', async () => {
  const [a, b, c] = [
    await registerUser(),
    await registerUser(),
    await registerUser(),
  ];
  const [socketA, socketB, socketC] = [
    await connect({ cookie: a.cookie }),
    await connect({ cookie: b.cookie }),
    await connect({ cookie: c.cookie }),
  ];

  // A senderId smuggled into the frame must be ignored.
  socketA.ws.send(
    JSON.stringify({
      type: 'typing',
      recipientId: b.id,
      isTyping: true,
      senderId: c.id,
    }),
  );
  expect(await nextEvent(socketB, 'typing')).toEqual({
    type: 'typing',
    senderId: a.id,
    isTyping: true,
  });

  sendEvent(socketA, { type: 'typing', recipientId: b.id, isTyping: false });
  expect(await nextEvent(socketB, 'typing')).toMatchObject({ isTyping: false });

  // Only the recipient hears it.
  await drain(socketA);
  await drain(socketC);
  expect(unread(socketA, 'typing')).toEqual([]);
  expect(unread(socketC, 'typing')).toEqual([]);
});

test('typing to yourself reaches nobody, not even your other tab', async () => {
  const a = await registerUser();
  const [typing, otherTab] = [
    await connect({ cookie: a.cookie }),
    await connect({ cookie: a.cookie }),
  ];
  sendEvent(typing, { type: 'typing', recipientId: a.id, isTyping: true });
  await drain(typing);
  await drain(otherTab);
  expect(unread(typing, 'typing')).toEqual([]);
  expect(unread(otherTab, 'typing')).toEqual([]);
});

// ---- sync ----

test('messages sent while B was offline arrive by sync, in id order', async () => {
  const [a, b] = [await registerUser(), await registerUser()];
  const socketA = await connect({ cookie: a.cookie });
  const sent: string[] = [];
  for (const content of ['first', 'second', 'third']) {
    sent.push((await sendMessage(socketA, b.id, content)).ack.messageId);
  }

  const socketB = await connect({ cookie: b.cookie });
  sendEvent(socketB, { type: 'sync', afterMessageId: '0' });
  const result = await nextEvent(socketB, 'sync.result');

  expect(result.hasMore).toBe(false);
  expect(result.messages.map((m: Message) => m.id)).toEqual(sent);
  expect(result.messages.map((m: Message) => m.content)).toEqual([
    'first',
    'second',
    'third',
  ]);

  // Syncing from the last id the tab has returns only what came after.
  sendEvent(socketB, { type: 'sync', afterMessageId: sent[1]! });
  const later = await nextEvent(socketB, 'sync.result');
  expect(later.messages.map((m: Message) => m.id)).toEqual([sent[2]]);
});

test('sync also returns the user’s own sent messages, and only their chats', async () => {
  const [a, b, c] = [
    await registerUser(),
    await registerUser(),
    await registerUser(),
  ];
  const [socketA, socketB] = [
    await connect({ cookie: a.cookie }),
    await connect({ cookie: b.cookie }),
  ];
  const toB = await sendMessage(socketA, b.id);
  await sendMessage(socketB, c.id);

  const secondTab = await connect({ cookie: a.cookie });
  sendEvent(secondTab, { type: 'sync', afterMessageId: '0' });
  const result = await nextEvent(secondTab, 'sync.result');
  expect(result.messages.map((m: Message) => m.id)).toEqual([
    toB.ack.messageId,
  ]);
});

test('sync returns hasMore when there is more than one batch', async () => {
  const [a, b] = [await registerUser(), await registerUser()];
  // Inserted directly: sending this many would hit the rate limit.
  await pool.query(
    `insert into messages (sender_id, recipient_id, client_message_id, content)
     select $1, $2, gen_random_uuid(), 'bulk ' || n
       from generate_series(1, $3::int) as n`,
    [a.id, b.id, SYNC_BATCH_SIZE + 1],
  );

  const socketB = await connect({ cookie: b.cookie });
  sendEvent(socketB, { type: 'sync', afterMessageId: '0' });
  const first = await nextEvent(socketB, 'sync.result');
  expect(first.messages).toHaveLength(SYNC_BATCH_SIZE);
  expect(first.hasMore).toBe(true);

  sendEvent(socketB, {
    type: 'sync',
    afterMessageId: first.messages.at(-1)!.id,
  });
  const second = await nextEvent(socketB, 'sync.result');
  expect(second.messages).toHaveLength(1);
  expect(second.hasMore).toBe(false);
});
