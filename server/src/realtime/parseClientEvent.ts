import {
  MAX_CONTENT_LENGTH,
  type ClientEvent,
  type ErrorCode,
} from '@chitchat/shared';

export type ParseResult =
  | { ok: true; event: ClientEvent }
  | { ok: false; code: ErrorCode; detail: string; clientMessageId?: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Ids are database integers sent as strings
function isId(value: unknown): value is string {
  return typeof value === 'string' && /^\d{1,19}$/.test(value);
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

function invalid(detail: string, clientMessageId?: string): ParseResult {
  return { ok: false, code: 'invalid_payload', detail, clientMessageId };
}

type Fields = Record<string, unknown>;

function parseMessageSend(fields: Fields): ParseResult {
  // Read this first so later errors can name the message that failed
  const clientMessageId = isUuid(fields.clientMessageId)
    ? fields.clientMessageId
    : undefined;
  if (!clientMessageId) return invalid('clientMessageId must be a UUID');
  if (!isId(fields.recipientId)) {
    return invalid('recipientId is missing or malformed', clientMessageId);
  }
  if (typeof fields.content !== 'string') {
    return invalid('content must be a string', clientMessageId);
  }
  const content = fields.content.trim();
  if (content.length < 1 || content.length > MAX_CONTENT_LENGTH) {
    return {
      ok: false,
      code: 'invalid_content',
      detail: `content must be 1 to ${MAX_CONTENT_LENGTH} characters`,
      clientMessageId,
    };
  }
  return {
    ok: true,
    event: {
      type: 'message.send',
      clientMessageId,
      recipientId: fields.recipientId,
      content,
    },
  };
}

function parseMessageDelivered(fields: Fields): ParseResult {
  if (!isId(fields.senderId)) {
    return invalid('senderId is missing or malformed');
  }
  if (!isId(fields.upToMessageId)) {
    return invalid('upToMessageId is missing or malformed');
  }
  return {
    ok: true,
    event: {
      type: 'message.delivered',
      senderId: fields.senderId,
      upToMessageId: fields.upToMessageId,
    },
  };
}

// Same checks as parseMessageDelivered, kept separate on purpose: each event
// can then change on its own and a new one is added by copying a whole case
function parseMessageRead(fields: Fields): ParseResult {
  if (!isId(fields.senderId)) {
    return invalid('senderId is missing or malformed');
  }
  if (!isId(fields.upToMessageId)) {
    return invalid('upToMessageId is missing or malformed');
  }
  return {
    ok: true,
    event: {
      type: 'message.read',
      senderId: fields.senderId,
      upToMessageId: fields.upToMessageId,
    },
  };
}

function parseTyping(fields: Fields): ParseResult {
  if (!isId(fields.recipientId)) {
    return invalid('recipientId is missing or malformed');
  }
  // Only a real boolean is accepted
  if (typeof fields.isTyping !== 'boolean') {
    return invalid('isTyping must be true or false');
  }
  return {
    ok: true,
    event: {
      type: 'typing',
      recipientId: fields.recipientId,
      isTyping: fields.isTyping,
    },
  };
}

function parseSync(fields: Fields): ParseResult {
  // "0" passes isId, which is what a tab with no messages yet sends
  if (!isId(fields.afterMessageId)) {
    return invalid('afterMessageId is missing or malformed');
  }
  return {
    ok: true,
    event: { type: 'sync', afterMessageId: fields.afterMessageId },
  };
}

export function parseClientEvent(raw: string): ParseResult {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return {
      ok: false,
      code: 'invalid_json',
      detail: 'Frame is not valid JSON',
    };
  }

  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return invalid('Frame must be a JSON object');
  }
  const fields = data as Fields;

  // Each parser builds its event field by field, so anything extra a client
  // sends never reaches the handlers or the database.
  switch (fields.type) {
    case 'message.send':
      return parseMessageSend(fields);
    case 'message.delivered':
      return parseMessageDelivered(fields);
    case 'message.read':
      return parseMessageRead(fields);
    case 'typing':
      return parseTyping(fields);
    case 'sync':
      return parseSync(fields);
    default:
      return { ok: false, code: 'unknown_type', detail: 'Unknown event type' };
  }
}
