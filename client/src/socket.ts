// The connection to the server: keeping it open, and making sure a message
// the user sent is delivered exactly once however often the connection
// drops. No React in here; the app passes callbacks.

import type {
  ClientEvent,
  ErrorCode,
  MessageSend,
  ServerError,
  ServerEvent,
} from '@chitchat/shared';
import { compareIds } from './ids';

export type ConnectionStatus = 'connecting' | 'online' | 'offline';

// The part of the browser's WebSocket this file uses. Tests pass a fake
// with the same shape.
export type SocketLike = {
  readyState: number;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  send(data: string): void;
  close(code?: number): void;
};
export type SocketConstructor = new (url: string) => SocketLike;

// Where the browser's 'offline' and 'online' events come from: the window.
// Tests pass a plain EventTarget.
export type NetworkEvents = Pick<
  EventTarget,
  'addEventListener' | 'removeEventListener'
>;

export type ChatSocketOptions = {
  onEvent: (event: ServerEvent) => void;
  onStatus: (status: ConnectionStatus) => void;
  // Called on every successful open. `synced` says whether a sync was sent,
  // which is only possible once a message id is known.
  onOpen: (info: { synced: boolean }) => void;
  // A send the server refused for a reason a retry cannot fix.
  onSendFailed: (clientMessageId: string, detail: string) => void;
  onSignedOut: () => void;
  WebSocketImpl?: SocketConstructor;
  url?: string;
  network?: NetworkEvents;
};

export type ChatSocket = {
  // Queued until the server acks it, across any number of reconnects.
  sendMessage: (event: MessageSend) => void;
  // For everything else. Returns false, and sends nothing, when offline.
  send: (event: Exclude<ClientEvent, MessageSend>) => boolean;
  close: () => void;
};

const OPEN = 1;
const NORMAL_CLOSE = 1000;
const SIGNED_OUT_CLOSE = 4001;

const BACKOFF_START_MS = 1000;
const BACKOFF_MAX_MS = 30_000;
const SEND_RETRY_MS = 3000;

// The message itself is the problem, so sending it again cannot help.
const FINAL_ERRORS: ErrorCode[] = [
  'invalid_content',
  'invalid_recipient',
  'invalid_payload',
];
// The server could not take it right now. The same message will be fine
// a little later.
const RETRYABLE_ERRORS: ErrorCode[] = ['rate_limited', 'internal_error'];

function pageUrl(): string {
  const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
  return `${scheme}://${window.location.host}/ws`;
}

// Doubles on every failed attempt up to the cap. The random half spreads
// clients out: after a server restart they would otherwise all come back
// at the same instants and knock it over again.
function backoffDelay(failedAttempts: number): number {
  const ceiling = Math.min(
    BACKOFF_MAX_MS,
    BACKOFF_START_MS * 2 ** failedAttempts,
  );
  return ceiling / 2 + (Math.random() * ceiling) / 2;
}

export function createChatSocket(options: ChatSocketOptions): ChatSocket {
  const Impl: SocketConstructor = options.WebSocketImpl ?? WebSocket;
  const url = options.url ?? pageUrl();
  const network: NetworkEvents = options.network ?? window;

  let ws: SocketLike | null = null;
  let closedByApp = false;
  let failedAttempts = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;

  // Sends that have no ack yet, oldest first. A Map keeps insertion order,
  // which is the order the user wrote them in.
  const outbox = new Map<string, MessageSend>();

  // The highest message id the live connection has delivered. Everything
  // after it is asked for again after a reconnect.
  let lastMessageId: string | null = null;
  // True from sending a sync until its last page arrives.
  let syncing = false;

  function isOpen(): boolean {
    return ws !== null && ws.readyState === OPEN;
  }

  function write(event: ClientEvent): void {
    ws?.send(JSON.stringify(event));
  }

  function flushOutbox(): void {
    for (const event of outbox.values()) write(event);
  }

  function noteMessageId(id: string): void {
    if (lastMessageId === null || compareIds(id, lastMessageId) > 0) {
      lastMessageId = id;
    }
  }

  function connect(): void {
    const socket = new Impl(url);
    ws = socket;

    socket.onopen = () => {
      if (ws !== socket) return;
      failedAttempts = 0;
      options.onStatus('online');

      // Sync goes first, so the server's replies arrive in order: what was
      // missed, then the acks for what is resent. Resending first could show
      // the user's own new message above older ones they had not seen yet.
      syncing = lastMessageId !== null;
      if (lastMessageId !== null) {
        write({ type: 'sync', afterMessageId: lastMessageId });
      }

      // Every unacked send goes again with the clientMessageId it had the
      // first time. If the server already saved it and only the ack was
      // lost, the id lets it reply with the original instead of saving a
      // second copy.
      flushOutbox();

      options.onOpen({ synced: syncing });
    };

    socket.onmessage = (message) => {
      if (ws !== socket) return;
      let event: ServerEvent;
      try {
        event = JSON.parse(String(message.data)) as ServerEvent;
      } catch {
        return;
      }
      handleEvent(event);
      options.onEvent(event);
    };

    socket.onclose = (close) => {
      if (ws !== socket) return;
      ws = null;
      syncing = false;
      clearTimeout(retryTimer);
      retryTimer = undefined;
      if (closedByApp) return;

      // The server closed this socket because the session was signed out.
      // Reconnecting would be refused every time, so the app is sent back
      // to the login screen instead.
      if (close.code === SIGNED_OUT_CLOSE) {
        stopWatchingNetwork();
        outbox.clear();
        options.onStatus('offline');
        options.onSignedOut();
        return;
      }

      options.onStatus('offline');
      reconnectTimer = setTimeout(connect, backoffDelay(failedAttempts));
      failedAttempts += 1;
    };
  }

  function handleEvent(event: ServerEvent): void {
    switch (event.type) {
      case 'message.ack':
        outbox.delete(event.clientMessageId);
        // While a sync is running, a live id can be far ahead of what the
        // sync has reached. Remembering it would skip the gap in between
        // if the connection dropped before the sync finished.
        if (!syncing) noteMessageId(event.messageId);
        return;

      case 'message.new':
        if (!syncing) noteMessageId(event.message.id);
        return;

      case 'sync.result': {
        const last = event.messages.at(-1);
        if (last) noteMessageId(last.id);
        if (event.hasMore && last && isOpen()) {
          write({ type: 'sync', afterMessageId: last.id });
          return;
        }
        syncing = false;
        return;
      }

      case 'error':
        handleError(event);
        return;

      case 'message.status':
      case 'typing':
      case 'presence':
        return;
    }
  }

  function handleError(error: ServerError): void {
    const id = error.clientMessageId;
    if (id === undefined || !outbox.has(id)) return;

    if (FINAL_ERRORS.includes(error.code)) {
      outbox.delete(id);
      options.onSendFailed(id, error.detail);
      return;
    }
    if (RETRYABLE_ERRORS.includes(error.code)) scheduleRetry();
  }

  // One timer for the whole outbox, not one per message, so the waiting
  // messages go out again together and in their original order.
  function scheduleRetry(): void {
    if (retryTimer !== undefined) return;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      if (isOpen()) flushOutbox();
    }, SEND_RETRY_MS);
  }

  function sendMessage(event: MessageSend): void {
    outbox.set(event.clientMessageId, event);
    // While older messages are waiting for a retry, a new one waits with
    // them. Sent now, it could be saved ahead of the ones before it.
    if (isOpen() && retryTimer === undefined) write(event);
  }

  function send(event: Exclude<ClientEvent, MessageSend>): boolean {
    // Receipts, typing and sync describe a moment. Sent late, after a
    // reconnect, they would be stale, so they are dropped rather than queued.
    if (!isOpen()) return false;
    write(event);
    return true;
  }

  // When the network goes away (wifi off, cable out) nothing tells the
  // socket: the browser can take minutes to report it as closed, and until
  // then the app would look online while nothing gets through. The browser
  // does notice the network itself straight away, so that is used instead.
  function onNetworkLost(): void {
    clearTimeout(reconnectTimer);
    clearTimeout(retryTimer);
    retryTimer = undefined;
    syncing = false;
    const socket = ws;
    // Cleared first, so the old socket's own close event is ignored when it
    // finally arrives and cannot start a second reconnect.
    ws = null;
    socket?.close();
    options.onStatus('offline');
  }

  // No backoff here: the wait was for the network, and it is back.
  function onNetworkBack(): void {
    if (ws !== null) return;
    clearTimeout(reconnectTimer);
    failedAttempts = 0;
    connect();
  }

  function stopWatchingNetwork(): void {
    network.removeEventListener('offline', onNetworkLost);
    network.removeEventListener('online', onNetworkBack);
  }

  function close(): void {
    closedByApp = true;
    stopWatchingNetwork();
    clearTimeout(reconnectTimer);
    clearTimeout(retryTimer);
    const socket = ws;
    ws = null;
    socket?.close(NORMAL_CLOSE);
  }

  network.addEventListener('offline', onNetworkLost);
  network.addEventListener('online', onNetworkBack);

  options.onStatus('connecting');
  connect();

  return { sendMessage, send, close };
}
