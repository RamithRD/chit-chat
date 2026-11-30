import type {
  ClientEvent,
  Message,
  MessageSend,
  ServerEvent,
} from '@chitchat/shared';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  createChatSocket,
  type ChatSocket,
  type ConnectionStatus,
  type SocketLike,
} from './socket';

// Stands in for the browser's WebSocket. A test plays the server: it opens
// the socket, pushes events in, closes it, and reads what was sent.
class FakeWebSocket implements SocketLike {
  static instances: FakeWebSocket[] = [];

  readyState = 0;
  onopen: SocketLike['onopen'] = null;
  onmessage: SocketLike['onmessage'] = null;
  onclose: SocketLike['onclose'] = null;
  sent: ClientEvent[] = [];

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as ClientEvent);
  }

  close(): void {
    this.readyState = 3;
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.({} as Event);
  }

  receive(event: ServerEvent): void {
    this.onmessage?.({ data: JSON.stringify(event) } as MessageEvent);
  }

  drop(code = 1006): void {
    this.readyState = 3;
    this.onclose?.({ code } as CloseEvent);
  }
}

const sockets = () => FakeWebSocket.instances;
const latest = () => FakeWebSocket.instances.at(-1)!;

type Calls = {
  events: ServerEvent[];
  statuses: ConnectionStatus[];
  opens: { synced: boolean }[];
  failed: { clientMessageId: string; detail: string }[];
  signedOut: number;
};

let calls: Calls;
let socket: ChatSocket;
// Stands in for the window, which is where 'offline' and 'online' fire.
let network: EventTarget;

function start(): void {
  socket = createChatSocket({
    url: 'ws://test/ws',
    WebSocketImpl: FakeWebSocket,
    network,
    onEvent: (event) => calls.events.push(event),
    onStatus: (status) => calls.statuses.push(status),
    onOpen: (info) => calls.opens.push(info),
    onSendFailed: (clientMessageId, detail) =>
      calls.failed.push({ clientMessageId, detail }),
    onSignedOut: () => (calls.signedOut += 1),
  });
}

function message(n: number): MessageSend {
  return {
    type: 'message.send',
    clientMessageId: `client-${n}`,
    recipientId: '22',
    content: `message ${n}`,
  };
}

function ack(n: number, messageId: string): ServerEvent {
  return {
    type: 'message.ack',
    clientMessageId: `client-${n}`,
    messageId,
    createdAt: '2026-11-30T10:00:00.000Z',
  };
}

function incomingMessage(id: string): Message {
  return {
    id,
    senderId: '22',
    recipientId: '11',
    content: 'hi',
    createdAt: '2026-11-30T10:00:00.000Z',
    deliveredAt: null,
    readAt: null,
  };
}

function incoming(id: string): ServerEvent {
  return { type: 'message.new', message: incomingMessage(id) };
}

// Drops the current socket and waits long enough for any backoff delay.
function reconnect(): FakeWebSocket {
  latest().drop();
  vi.advanceTimersByTime(30_000);
  latest().open();
  return latest();
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeWebSocket.instances = [];
  network = new EventTarget();
  calls = { events: [], statuses: [], opens: [], failed: [], signedOut: 0 };
});

afterEach(() => {
  socket.close();
  vi.useRealTimers();
});

describe('connection status', () => {
  test('connecting, then online, then offline when it drops', () => {
    start();
    expect(calls.statuses).toEqual(['connecting']);
    latest().open();
    expect(calls.statuses).toEqual(['connecting', 'online']);
    latest().drop();
    expect(calls.statuses).toEqual(['connecting', 'online', 'offline']);
  });

  test('server events are passed on to the app', () => {
    start();
    latest().open();
    latest().receive(incoming('5'));
    expect(calls.events).toEqual([incoming('5')]);
  });
});

describe('reconnecting', () => {
  test('the delay grows with each failed attempt, up to 30 seconds', () => {
    start();
    // Each attempt fails before it opens. The delay is somewhere between
    // half the step and the whole step, so both ends are checked.
    const steps = [1000, 2000, 4000, 8000, 16_000, 30_000, 30_000];
    for (const step of steps) {
      const before = sockets().length;
      latest().drop();
      vi.advanceTimersByTime(step / 2 - 1);
      expect(sockets().length, `too early for ${step}`).toBe(before);
      vi.advanceTimersByTime(step / 2 + 1);
      expect(sockets().length, `too late for ${step}`).toBe(before + 1);
    }
  });

  test('a successful open resets the delay', () => {
    start();
    for (let i = 0; i < 4; i++) {
      latest().drop();
      vi.advanceTimersByTime(30_000);
    }
    latest().open();

    const before = sockets().length;
    latest().drop();
    vi.advanceTimersByTime(1000);
    expect(sockets().length).toBe(before + 1);
  });

  test('close code 4001 does not reconnect and reports signed out', () => {
    start();
    latest().open();
    latest().drop(4001);
    vi.advanceTimersByTime(120_000);

    expect(sockets()).toHaveLength(1);
    expect(calls.signedOut).toBe(1);
    expect(calls.statuses.at(-1)).toBe('offline');
  });

  test('close() by the app stops everything and reports nothing more', () => {
    start();
    latest().open();
    const statuses = [...calls.statuses];
    socket.close();
    vi.advanceTimersByTime(120_000);

    expect(sockets()).toHaveLength(1);
    expect(calls.statuses).toEqual(statuses);
    expect(calls.signedOut).toBe(0);
  });
});

describe('the outbox', () => {
  test('a message is sent at once when online', () => {
    start();
    latest().open();
    socket.sendMessage(message(1));
    expect(latest().sent).toEqual([message(1)]);
  });

  test('messages written while offline go out on the next open, in order', () => {
    start();
    socket.sendMessage(message(1));
    socket.sendMessage(message(2));
    expect(latest().sent).toEqual([]);
    latest().open();
    expect(latest().sent).toEqual([message(1), message(2)]);
  });

  test('after a reconnect: sync first, then the outbox in order with the same ids', () => {
    start();
    latest().open();
    latest().receive(incoming('40'));
    socket.sendMessage(message(1));
    socket.sendMessage(message(2));
    socket.sendMessage(message(3));

    const second = reconnect();
    expect(second.sent).toEqual([
      { type: 'sync', afterMessageId: '40' },
      message(1),
      message(2),
      message(3),
    ]);
    expect(calls.opens).toEqual([{ synced: false }, { synced: true }]);
  });

  test('with no message id known yet, no sync is sent', () => {
    start();
    latest().open();
    socket.sendMessage(message(1));
    const second = reconnect();
    expect(second.sent).toEqual([message(1)]);
    expect(calls.opens.at(-1)).toEqual({ synced: false });
  });

  test('an ack removes the entry, so it is not resent', () => {
    start();
    latest().open();
    socket.sendMessage(message(1));
    socket.sendMessage(message(2));
    latest().receive(ack(1, '50'));

    const second = reconnect();
    expect(second.sent).toEqual([
      { type: 'sync', afterMessageId: '50' },
      message(2),
    ]);
  });

  test.each([
    'invalid_content',
    'invalid_recipient',
    'invalid_payload',
  ] as const)(
    '%s ends the send: reported as failed and never resent',
    (code) => {
      start();
      latest().open();
      socket.sendMessage(message(1));
      latest().receive({
        type: 'error',
        code,
        detail: 'No good',
        clientMessageId: 'client-1',
      });

      expect(calls.failed).toEqual([
        { clientMessageId: 'client-1', detail: 'No good' },
      ]);
      vi.advanceTimersByTime(60_000);
      expect(latest().sent).toEqual([message(1)]);
      expect(reconnect().sent).toEqual([]);
    },
  );

  test.each(['rate_limited', 'internal_error'] as const)(
    '%s keeps the send and retries it after a few seconds',
    (code) => {
      start();
      latest().open();
      socket.sendMessage(message(1));
      latest().receive({
        type: 'error',
        code,
        detail: 'Later',
        clientMessageId: 'client-1',
      });

      expect(calls.failed).toEqual([]);
      vi.advanceTimersByTime(2999);
      expect(latest().sent).toEqual([message(1)]);
      vi.advanceTimersByTime(1);
      expect(latest().sent).toEqual([message(1), message(1)]);
    },
  );

  test('a message written during a retry wait goes out after the waiting ones', () => {
    start();
    latest().open();
    socket.sendMessage(message(1));
    latest().receive({
      type: 'error',
      code: 'rate_limited',
      detail: 'Later',
      clientMessageId: 'client-1',
    });

    socket.sendMessage(message(2));
    expect(latest().sent).toEqual([message(1)]);
    vi.advanceTimersByTime(3000);
    expect(latest().sent).toEqual([message(1), message(1), message(2)]);
  });

  test('an error about something else leaves the outbox alone', () => {
    start();
    latest().open();
    socket.sendMessage(message(1));
    latest().receive({ type: 'error', code: 'invalid_json', detail: 'x' });
    latest().receive({
      type: 'error',
      code: 'invalid_content',
      detail: 'x',
      clientMessageId: 'someone-else',
    });
    expect(calls.failed).toEqual([]);
    expect(reconnect().sent).toEqual([message(1)]);
  });

  test('retrying a failed message sends it again with the same id', () => {
    start();
    latest().open();
    socket.sendMessage(message(1));
    latest().receive({
      type: 'error',
      code: 'invalid_recipient',
      detail: 'No such user',
      clientMessageId: 'client-1',
    });
    socket.sendMessage(message(1));
    expect(latest().sent).toEqual([message(1), message(1)]);
  });
});

describe('events other than message.send', () => {
  test('are sent when online', () => {
    start();
    latest().open();
    const sent = socket.send({
      type: 'typing',
      recipientId: '22',
      isTyping: true,
    });
    expect(sent).toBe(true);
    expect(latest().sent).toHaveLength(1);
  });

  test('are dropped when offline, and not sent later', () => {
    start();
    const sent = socket.send({
      type: 'message.read',
      senderId: '22',
      upToMessageId: '9',
    });
    expect(sent).toBe(false);
    latest().open();
    expect(latest().sent).toEqual([]);
  });
});

describe('sync', () => {
  test('asks again from the last id while there is more', () => {
    start();
    latest().open();
    latest().receive(incoming('9'));
    const second = reconnect();
    expect(second.sent).toEqual([{ type: 'sync', afterMessageId: '9' }]);

    const page = (ids: string[], hasMore: boolean): ServerEvent => ({
      type: 'sync.result',
      hasMore,
      messages: ids.map((id) => incomingMessage(id)),
    });
    second.receive(page(['10', '11'], true));
    expect(second.sent.at(-1)).toEqual({ type: 'sync', afterMessageId: '11' });
    second.receive(page(['12'], false));
    expect(second.sent).toHaveLength(2);

    // The next reconnect starts from where the sync ended.
    expect(reconnect().sent).toEqual([{ type: 'sync', afterMessageId: '12' }]);
  });

  test('ids are compared as numbers, not text: 100 is after 99', () => {
    start();
    latest().open();
    latest().receive(incoming('99'));
    latest().receive(incoming('100'));
    expect(reconnect().sent).toEqual([{ type: 'sync', afterMessageId: '100' }]);
  });

  test('a live message during an unfinished sync does not move the sync point', () => {
    start();
    latest().open();
    latest().receive(incoming('9'));
    const second = reconnect();

    // One page of the sync arrives, then a much newer live message, then
    // the connection drops before the sync is finished.
    second.receive({
      type: 'sync.result',
      hasMore: true,
      messages: [incomingMessage('10')],
    });
    second.receive(incoming('500'));

    // Resuming from 500 would lose everything between 10 and 500.
    expect(reconnect().sent[0]).toEqual({ type: 'sync', afterMessageId: '10' });
  });
});

describe('the network going away', () => {
  const goOffline = () => network.dispatchEvent(new Event('offline'));
  const goOnline = () => network.dispatchEvent(new Event('online'));

  test("'offline' drops the socket, reports offline and does not retry", () => {
    start();
    latest().open();
    const first = latest();

    goOffline();
    expect(first.readyState).toBe(3);
    expect(calls.statuses).toEqual(['connecting', 'online', 'offline']);

    vi.advanceTimersByTime(120_000);
    expect(sockets().length).toBe(1);
  });

  test("'offline' cancels a reconnect that was already waiting", () => {
    start();
    latest().open();
    latest().drop();
    goOffline();
    vi.advanceTimersByTime(120_000);
    expect(sockets().length).toBe(1);
  });

  test("'online' reconnects at once, without the backoff delay", () => {
    start();
    // Several failures in a row, so the next delay would be a long one.
    for (let i = 0; i < 5; i++) {
      latest().drop();
      vi.advanceTimersByTime(30_000);
    }
    goOffline();
    const before = sockets().length;

    goOnline();
    expect(sockets().length).toBe(before + 1);
    latest().open();
    expect(calls.statuses.at(-1)).toBe('online');
  });

  test('the late close of the dropped socket does not start a second reconnect', () => {
    start();
    latest().open();
    const first = latest();
    goOffline();
    goOnline();
    expect(sockets().length).toBe(2);

    first.drop();
    vi.advanceTimersByTime(120_000);
    expect(sockets().length).toBe(2);
  });

  test('unacked sends survive and are resent after the sync', () => {
    start();
    latest().open();
    latest().receive(incoming('7'));
    socket.sendMessage(message(1));

    goOffline();
    socket.sendMessage(message(2));
    goOnline();
    latest().open();

    expect(latest().sent).toEqual([
      { type: 'sync', afterMessageId: '7' },
      message(1),
      message(2),
    ]);
  });

  test("'online' while a socket is already open changes nothing", () => {
    start();
    latest().open();
    goOnline();
    expect(sockets().length).toBe(1);
  });

  test('both listeners are removed on close', () => {
    start();
    latest().open();
    socket.close();

    goOffline();
    goOnline();
    expect(sockets().length).toBe(1);
    expect(calls.statuses).toEqual(['connecting', 'online']);
  });

  test('after a sign-out close, coming back online does not reconnect', () => {
    start();
    latest().open();
    latest().drop(4001);
    goOnline();
    expect(sockets().length).toBe(1);
  });
});
