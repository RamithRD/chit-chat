// Types and limits for the ChitChat protocol, spec is docs/PROTOCOL.md.

// Accounts and sessions

// also enforced by a check in 001_init.sql
export const USERNAME_PATTERN = /^[a-z0-9_]{3,20}$/;
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 200;
export const SESSION_COOKIE_NAME = 'sid';

// Messages
export const MAX_CONTENT_LENGTH = 4000;
export const HISTORY_DEFAULT_LIMIT = 50;
export const HISTORY_MAX_LIMIT = 100;
export const SYNC_BATCH_SIZE = 200;

// WebSocket connection
export const MAX_FRAME_BYTES = 16 * 1024;
export const HEARTBEAT_INTERVAL_MS = 30_000;
export const TYPING_TIMEOUT_MS = 5_000;

// ---- Shared objects ----

export type User = {
  id: string;
  username: string;
};

export type Message = {
  id: string;
  senderId: string;
  recipientId: string;
  content: string;
  createdAt: string;
  deliveredAt: string | null;
  readAt: string | null;
};

// ---- WebSocket: client to server ----

export type MessageSend = {
  type: 'message.send';
  clientMessageId: string;
  recipientId: string;
  content: string;
};

export type MessageDelivered = {
  type: 'message.delivered';
  senderId: string;
  upToMessageId: string;
};

export type MessageRead = {
  type: 'message.read';
  senderId: string;
  upToMessageId: string;
};

export type TypingSend = {
  type: 'typing';
  recipientId: string;
  isTyping: boolean;
};

export type Sync = {
  type: 'sync';
  afterMessageId: string;
};

// Everything a client may send.
export type ClientEvent =
  MessageSend | MessageDelivered | MessageRead | TypingSend | Sync;

// ---- WebSocket: server to client ----

export type MessageAck = {
  type: 'message.ack';
  clientMessageId: string;
  messageId: string;
  createdAt: string;
};

export type MessageNew = {
  type: 'message.new';
  message: Message;
};

export type MessageStatus = {
  type: 'message.status';
  senderId: string;
  recipientId: string;
  upToMessageId: string;
  status: 'delivered' | 'read';
  timestamp: string;
};

export type SyncResult = {
  type: 'sync.result';
  messages: Message[];
  hasMore: boolean;
};

export type TypingNotice = {
  type: 'typing';
  senderId: string;
  isTyping: boolean;
};

export type Presence = {
  type: 'presence';
  userId: string;
  isOnline: boolean;
};

export type ErrorCode =
  | 'invalid_json'
  | 'unknown_type'
  | 'invalid_payload'
  | 'invalid_content'
  | 'invalid_recipient'
  | 'rate_limited'
  | 'internal_error';

export type ServerError = {
  type: 'error';
  code: ErrorCode;
  detail: string;
  // Present only when the error is about a message.send, so the client can mark that message as failed.
  clientMessageId?: string;
};

// Everything the server may send.
export type ServerEvent =
  | MessageAck
  | MessageNew
  | MessageStatus
  | SyncResult
  | TypingNotice
  | Presence
  | ServerError;

// ---- HTTP ----

// Body of POST /api/register and POST /api/login.
export type Credentials = {
  username: string;
  password: string;
};

// Reply from register, login and GET /api/me.
export type UserResponse = {
  user: User;
};

// A user as shown in the caller's list of people to chat with.
export type Contact = User & { isOnline: boolean; unreadCount: number };

// Reply from GET /api/users.
export type UsersResponse = {
  users: Contact[];
};

// Reply from GET /api/conversations/:userId/messages.
export type HistoryResponse = {
  messages: Message[];
  hasMore: boolean;
};

export type HttpErrorCode =
  | 'invalid_input'
  | 'invalid_credentials'
  | 'unauthenticated'
  | 'not_found'
  | 'username_taken'
  | 'internal_error';

export type HttpError = {
  code: HttpErrorCode;
  detail: string;
};
