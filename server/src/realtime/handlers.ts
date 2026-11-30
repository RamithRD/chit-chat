// What each client event means: one function per event. Each asks the
// message service to do the database work, then decides which sockets are
// told. To add an event, copy a handler and add a case to handleEvent.

import type { WebSocket } from 'ws';
import type {
  ClientEvent,
  MessageDelivered,
  MessageRead,
  MessageSend,
  Sync,
  TypingSend,
  User,
} from '@chitchat/shared';
import {
  markDelivered,
  markRead,
  messagesAfter,
  saveMessage,
} from './messageService.js';
import { send, sendToUser } from './send.js';

const RATE_LIMIT_MAX_SENDS = 20;
const RATE_LIMIT_WINDOW_MS = 10_000;

// When each socket's recent sends happened. A WeakMap, so a closed socket's
// entry disappears with it and needs no cleanup.
const recentSends = new WeakMap<WebSocket, number[]>();

function isRateLimited(ws: WebSocket): boolean {
  const now = Date.now();
  const earlier = recentSends.get(ws) ?? [];
  const inWindow = earlier.filter((time) => now - time < RATE_LIMIT_WINDOW_MS);
  if (inWindow.length >= RATE_LIMIT_MAX_SENDS) {
    recentSends.set(ws, inWindow);
    return true;
  }
  inWindow.push(now);
  recentSends.set(ws, inWindow);
  return false;
}

async function onMessageSend(
  ws: WebSocket,
  user: User,
  event: MessageSend,
): Promise<void> {
  if (isRateLimited(ws)) {
    send(ws, {
      type: 'error',
      code: 'rate_limited',
      detail: 'Too many messages. Wait a few seconds and try again',
      clientMessageId: event.clientMessageId,
    });
    return;
  }

  // Saved before anyone is told. If the server stopped right after this
  // line, the message would still reach the recipient on their next sync.
  // Told first and saved after, a crash would leave a message that one
  // person saw and that no longer exists.
  const saved = await saveMessage(user.id, event);
  if (!saved.ok) {
    send(ws, {
      type: 'error',
      code: saved.code,
      detail: saved.detail,
      clientMessageId: event.clientMessageId,
    });
    return;
  }
  const { message, isNew } = saved;

  // A resend is acked again, with the original id and time. The client only
  // resends because the first ack never arrived, so staying silent would
  // leave the message shown as "sending" forever.
  send(ws, {
    type: 'message.ack',
    clientMessageId: event.clientMessageId,
    messageId: message.id,
    createdAt: message.createdAt,
  });

  // Everyone else was told the first time. Telling them again would show
  // the message twice.
  if (!isNew) return;

  sendToUser(message.recipientId, { type: 'message.new', message });
  // The sender's other tabs need the message too. The sending tab already
  // has it and got the ack instead.
  sendToUser(user.id, { type: 'message.new', message }, ws);
}

async function onMessageDelivered(
  user: User,
  event: MessageDelivered,
): Promise<void> {
  // The session user is passed as the recipient, so a user can only mark
  // messages that were sent to them.
  const change = await markDelivered(
    user.id,
    event.senderId,
    event.upToMessageId,
  );
  // Nothing changed: already delivered, or not this user's messages.
  if (!change) return;

  sendToUser(event.senderId, {
    type: 'message.status',
    senderId: event.senderId,
    recipientId: user.id,
    // The id the database actually reached, never the one the client sent.
    upToMessageId: change.upToMessageId,
    status: 'delivered',
    timestamp: change.timestamp,
  });
}

async function onMessageRead(
  ws: WebSocket,
  user: User,
  event: MessageRead,
): Promise<void> {
  const change = await markRead(user.id, event.senderId, event.upToMessageId);
  if (!change) return;

  const status = {
    type: 'message.status',
    senderId: event.senderId,
    recipientId: user.id,
    upToMessageId: change.upToMessageId,
    status: 'read',
    timestamp: change.timestamp,
  } as const;

  sendToUser(event.senderId, status);
  // The reader's other tabs clear their unread marker as well. The tab that
  // did the reading already knows.
  sendToUser(user.id, status, ws);
}

function onTyping(user: User, event: TypingSend): void {
  // Sending to yourself is not a chat, so there is nobody to tell.
  if (event.recipientId === user.id) return;

  // senderId is the session user. The event has no such field, and if it
  // did it could not be trusted: anyone could type "as" someone else.
  sendToUser(event.recipientId, {
    type: 'typing',
    senderId: user.id,
    isTyping: event.isTyping,
  });
}

async function onSync(ws: WebSocket, user: User, event: Sync): Promise<void> {
  const { messages, hasMore } = await messagesAfter(
    user.id,
    event.afterMessageId,
  );
  send(ws, { type: 'sync.result', messages, hasMore });
}

// Anything a handler throws is caught by the gateway, which answers with
// internal_error. Handlers only deal with the errors they expect.
export async function handleEvent(
  ws: WebSocket,
  user: User,
  event: ClientEvent,
): Promise<void> {
  switch (event.type) {
    case 'message.send':
      return onMessageSend(ws, user, event);
    case 'message.delivered':
      return onMessageDelivered(user, event);
    case 'message.read':
      return onMessageRead(ws, user, event);
    case 'typing':
      return onTyping(user, event);
    case 'sync':
      return onSync(ws, user, event);
  }
}
