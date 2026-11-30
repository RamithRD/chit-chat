// Everything the realtime layer asks of the database. SQL only: this file
// knows nothing about sockets, so it can be tested and reused without one.

import { SYNC_BATCH_SIZE, type Message } from '@chitchat/shared';
import { pool } from '../db/pool.js';

type MessageRow = {
  id: string;
  sender_id: string;
  recipient_id: string;
  content: string;
  created_at: Date;
  delivered_at: Date | null;
  read_at: Date | null;
};

// The one place a database row becomes the Message that clients see. pg
// already returns bigint columns as strings, which is what the protocol
// wants, because a 64-bit id does not fit safely in a JavaScript number.
function toMessage(row: MessageRow): Message {
  return {
    id: row.id,
    senderId: row.sender_id,
    recipientId: row.recipient_id,
    content: row.content,
    createdAt: row.created_at.toISOString(),
    deliveredAt: row.delivered_at ? row.delivered_at.toISOString() : null,
    readAt: row.read_at ? row.read_at.toISOString() : null,
  };
}

// Postgres error codes this file turns into protocol errors.
const FOREIGN_KEY_VIOLATION = '23503';
const NUMBER_OUT_OF_RANGE = '22003';
const INVALID_TEXT = '22021';

export type NewMessage = {
  clientMessageId: string;
  recipientId: string;
  content: string;
};

export type SaveResult =
  | { ok: true; message: Message; isNew: boolean }
  | {
      ok: false;
      code: 'invalid_recipient' | 'invalid_content';
      detail: string;
    };

const NO_SUCH_RECIPIENT: SaveResult = {
  ok: false,
  code: 'invalid_recipient',
  detail: 'The recipient does not exist',
};

export async function saveMessage(
  senderId: string,
  { clientMessageId, recipientId, content }: NewMessage,
): Promise<SaveResult> {
  // Checked here rather than left to the table's check constraint, so the
  // sender gets a clear reason instead of a generic failure.
  if (recipientId === senderId) {
    return {
      ok: false,
      code: 'invalid_recipient',
      detail: 'You cannot send a message to yourself',
    };
  }

  let inserted: MessageRow | undefined;
  try {
    // One statement decides between "new" and "resend". Checking for the row
    // first and inserting after would let two copies of the same resend both
    // pass the check and both insert.
    const { rows } = await pool.query<MessageRow>(
      `insert into messages (sender_id, recipient_id, client_message_id, content)
       values ($1, $2, $3, $4)
       on conflict (sender_id, client_message_id) do nothing
       returning id, sender_id, recipient_id, content,
                 created_at, delivered_at, read_at`,
      [senderId, recipientId, clientMessageId, content],
    );
    inserted = rows[0];
  } catch (err) {
    const { code, constraint } = err as { code?: string; constraint?: string };
    if (
      code === FOREIGN_KEY_VIOLATION &&
      constraint === 'messages_recipient_id_fkey'
    ) {
      return NO_SUCH_RECIPIENT;
    }
    // An id too large for the column cannot belong to any user either.
    if (code === NUMBER_OUT_OF_RANGE) return NO_SUCH_RECIPIENT;
    // Postgres text cannot hold a NUL character. Retrying would fail the
    // same way, so this must not surface as a retryable internal error.
    if (code === INVALID_TEXT) {
      return {
        ok: false,
        code: 'invalid_content',
        detail: 'content contains a character that cannot be stored',
      };
    }
    throw err;
  }

  if (inserted) return { ok: true, message: toMessage(inserted), isNew: true };

  // Nothing came back, so this clientMessageId was saved before: a resend.
  // The original row is returned untouched, whatever the resend contained.
  const { rows } = await pool.query<MessageRow>(
    `select id, sender_id, recipient_id, content,
            created_at, delivered_at, read_at
       from messages
      where sender_id = $1 and client_message_id = $2`,
    [senderId, clientMessageId],
  );
  const original = rows[0];
  if (!original) throw new Error('resent message not found after conflict');
  return { ok: true, message: toMessage(original), isNew: false };
}

// What a delivered or read update changed. upToMessageId is the highest id
// the UPDATE touched, not the id the client asked for: a client can name an
// id far above any real message, and passing that on would tell the sender
// that messages they have not written yet were already delivered.
export type StatusChange = { upToMessageId: string; timestamp: string };

type ChangeRow = { up_to_message_id: string | null; changed_at: Date | null };

// The queries below aggregate over the changed rows, so they always return
// one row; its columns are null when the UPDATE matched nothing.
function toStatusChange(row: ChangeRow | undefined): StatusChange | null {
  if (!row || row.up_to_message_id === null || row.changed_at === null) {
    return null;
  }
  return {
    upToMessageId: row.up_to_message_id,
    timestamp: row.changed_at.toISOString(),
  };
}

// "Every message from senderId to me, up to this id, has reached my screen."
// Returns null when nothing changed.
export async function markDelivered(
  recipientId: string,
  senderId: string,
  upToMessageId: string,
): Promise<StatusChange | null> {
  // recipient_id is always the caller. Without that filter any signed-in
  // user could mark other people's conversations as delivered.
  // `delivered_at is null` keeps the first timestamp when the event repeats,
  // and makes "no row changed" mean "nothing new to announce".
  const { rows } = await pool.query<ChangeRow>(
    `with changed as (
       update messages
          set delivered_at = now()
        where recipient_id = $1
          and sender_id = $2
          and id <= $3
          and delivered_at is null
        returning id, delivered_at
     )
     select max(id)::text as up_to_message_id,
            max(delivered_at) as changed_at
       from changed`,
    [recipientId, senderId, upToMessageId],
  );
  return toStatusChange(rows[0]);
}

// Same as markDelivered, for "has been seen". Returns null when nothing
// changed.
export async function markRead(
  recipientId: string,
  senderId: string,
  upToMessageId: string,
): Promise<StatusChange | null> {
  // A read message has, by definition, been delivered. A tab that opens a
  // chat directly may never send message.delivered, and the table refuses a
  // row that is read but not delivered, so both are set here.
  const { rows } = await pool.query<ChangeRow>(
    `with changed as (
       update messages
          set read_at = now(),
              delivered_at = coalesce(delivered_at, now())
        where recipient_id = $1
          and sender_id = $2
          and id <= $3
          and read_at is null
        returning id, read_at
     )
     select max(id)::text as up_to_message_id,
            max(read_at) as changed_at
       from changed`,
    [recipientId, senderId, upToMessageId],
  );
  return toStatusChange(rows[0]);
}

// Catch-up after a reconnect: everything the user sent or received after
// the id their tab already has.
export async function messagesAfter(
  userId: string,
  afterMessageId: string,
): Promise<{ messages: Message[]; hasMore: boolean }> {
  // One row more than a batch is requested. If it comes back there is more
  // to fetch, and it is dropped from this reply.
  const { rows } = await pool.query<MessageRow>(
    `select id, sender_id, recipient_id, content,
            created_at, delivered_at, read_at
       from messages
      where id > $2
        and (sender_id = $1 or recipient_id = $1)
      order by id
      limit $3`,
    [userId, afterMessageId, SYNC_BATCH_SIZE + 1],
  );
  const hasMore = rows.length > SYNC_BATCH_SIZE;
  const messages = rows.slice(0, SYNC_BATCH_SIZE).map(toMessage);
  return { messages, hasMore };
}

// One page of the chat between two users, for the history endpoint: the
// most recent `limit` messages, or the ones just before beforeMessageId
// when the client is scrolling back.
export async function conversationHistory(
  userId: string,
  otherUserId: string,
  limit: number,
  beforeMessageId?: string,
): Promise<{ messages: Message[]; hasMore: boolean }> {
  // lower_user_id and higher_user_id hold the pair smaller-first, whoever
  // sent the message, so both directions of the chat are one range of
  // messages_chat_idx. Filtering on sender and recipient would need an OR
  // that the index cannot serve.
  // Newest first so the limit keeps the most recent rows. One more than the
  // limit is requested; if it comes back there is an older page.
  const { rows } = await pool.query<MessageRow>(
    `select id, sender_id, recipient_id, content,
            created_at, delivered_at, read_at
       from messages
      where lower_user_id = least($1::bigint, $2::bigint)
        and higher_user_id = greatest($1::bigint, $2::bigint)
        and ($3::bigint is null or id < $3)
      order by id desc
      limit $4`,
    [userId, otherUserId, beforeMessageId ?? null, limit + 1],
  );
  const hasMore = rows.length > limit;
  // Reversed because the client shows a chat oldest first.
  const messages = rows.slice(0, limit).reverse().map(toMessage);
  return { messages, hasMore };
}
