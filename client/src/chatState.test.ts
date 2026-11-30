import type { Contact, Message, ServerEvent } from '@chitchat/shared';
import { describe, expect, test } from 'vitest';
import {
  chatReducer,
  chatWith,
  deliveryStatus,
  initialChatState,
  totalUnread,
  type ChatAction,
  type ChatState,
} from './chatState';

const ME = '11';
const BOB = '22';
const CAROL = '33';

function contact(id: string, username: string, unreadCount = 0): Contact {
  return { id, username, isOnline: false, unreadCount };
}

function message(id: string, from: string, to: string): Message {
  return {
    id,
    senderId: from,
    recipientId: to,
    content: `message ${id}`,
    createdAt: '2026-11-30T10:00:00.000Z',
    deliveredAt: null,
    readAt: null,
  };
}

function run(state: ChatState, ...actions: ChatAction[]): ChatState {
  return actions.reduce(chatReducer, state);
}

const server = (event: ServerEvent): ChatAction => ({ type: 'server', event });
const incoming = (id: string, from = BOB) =>
  server({ type: 'message.new', message: message(id, from, ME) });

function start(): ChatState {
  return run(initialChatState(ME), {
    type: 'contactsLoaded',
    contacts: [contact(BOB, 'bob'), contact(CAROL, 'carol')],
  });
}

const ids = (state: ChatState, contactId: string) =>
  chatWith(state, contactId).messages.map((m) => m.id);
const unread = (state: ChatState, contactId: string) =>
  state.contacts.find((c) => c.id === contactId)!.unreadCount;

describe('sending', () => {
  const sendStarted: ChatAction = {
    type: 'sendStarted',
    clientMessageId: 'client-1',
    recipientId: BOB,
    content: 'hello',
  };

  test('a new message is pending and marked as sending', () => {
    const state = run(start(), sendStarted);
    expect(chatWith(state, BOB).pending).toEqual([
      { clientMessageId: 'client-1', content: 'hello', status: 'sending' },
    ]);
    expect(chatWith(state, BOB).messages).toEqual([]);
  });

  test('an ack replaces the pending message with the real one', () => {
    const state = run(
      start(),
      sendStarted,
      server({
        type: 'message.ack',
        clientMessageId: 'client-1',
        messageId: '7',
        createdAt: '2026-11-30T10:00:05.000Z',
      }),
    );
    expect(chatWith(state, BOB).pending).toEqual([]);
    expect(chatWith(state, BOB).messages).toEqual([
      {
        id: '7',
        senderId: ME,
        recipientId: BOB,
        content: 'hello',
        createdAt: '2026-11-30T10:00:05.000Z',
        deliveredAt: null,
        readAt: null,
      },
    ]);
  });

  test('a second ack for the same send changes nothing', () => {
    const ack = server({
      type: 'message.ack',
      clientMessageId: 'client-1',
      messageId: '7',
      createdAt: '2026-11-30T10:00:05.000Z',
    });
    const once = run(start(), sendStarted, ack);
    expect(run(once, ack)).toBe(once);
  });

  test('an ack for a message already received by sync leaves one copy', () => {
    const state = run(
      start(),
      sendStarted,
      server({
        type: 'sync.result',
        hasMore: false,
        messages: [message('7', ME, BOB)],
      }),
      server({
        type: 'message.ack',
        clientMessageId: 'client-1',
        messageId: '7',
        createdAt: '2026-11-30T10:00:05.000Z',
      }),
    );
    expect(ids(state, BOB)).toEqual(['7']);
    expect(chatWith(state, BOB).pending).toEqual([]);
  });

  test('a failed send is marked failed with the reason, and a retry clears it', () => {
    const failed = run(start(), sendStarted, {
      type: 'sendFailed',
      clientMessageId: 'client-1',
      detail: 'The recipient does not exist',
    });
    expect(chatWith(failed, BOB).pending).toEqual([
      {
        clientMessageId: 'client-1',
        content: 'hello',
        status: 'failed',
        error: 'The recipient does not exist',
      },
    ]);

    const retried = run(failed, {
      type: 'sendRetried',
      clientMessageId: 'client-1',
    });
    expect(chatWith(retried, BOB).pending[0]).toMatchObject({
      status: 'sending',
      error: undefined,
    });
  });

  test('a server error event alone does not fail a send', () => {
    // rate_limited is retried by the socket, so the message keeps "sending".
    const state = run(
      start(),
      sendStarted,
      server({
        type: 'error',
        code: 'rate_limited',
        detail: 'Slow down',
        clientMessageId: 'client-1',
      }),
    );
    expect(chatWith(state, BOB).pending[0]!.status).toBe('sending');
  });
});

describe('receiving', () => {
  test('a message is filed under the other person, whoever sent it', () => {
    const state = run(
      start(),
      incoming('1', BOB),
      // My own message, sent from another tab.
      server({ type: 'message.new', message: message('2', ME, BOB) }),
      incoming('3', CAROL),
    );
    expect(ids(state, BOB)).toEqual(['1', '2']);
    expect(ids(state, CAROL)).toEqual(['3']);
  });

  test('a duplicate message.new is ignored', () => {
    const once = run(start(), incoming('1'));
    const twice = run(once, incoming('1'));
    expect(ids(twice, BOB)).toEqual(['1']);
    expect(unread(twice, BOB)).toBe(1);
  });

  test('messages arriving out of order end up sorted by id', () => {
    const state = run(
      start(),
      incoming('100'),
      incoming('9'),
      incoming('99'),
      incoming('10'),
    );
    expect(ids(state, BOB)).toEqual(['9', '10', '99', '100']);
  });

  test('sync.result merges into every chat it touches, without duplicates', () => {
    const state = run(
      start(),
      incoming('2'),
      server({
        type: 'sync.result',
        hasMore: false,
        messages: [
          message('1', ME, BOB),
          message('2', BOB, ME),
          message('3', CAROL, ME),
        ],
      }),
    );
    expect(ids(state, BOB)).toEqual(['1', '2']);
    expect(ids(state, CAROL)).toEqual(['3']);
  });

  test('a history page merges with what arrived live', () => {
    const state = run(start(), incoming('5'), {
      type: 'historyLoaded',
      contactId: BOB,
      messages: [
        message('3', ME, BOB),
        message('4', BOB, ME),
        message('5', BOB, ME),
      ],
      hasMore: true,
    });
    expect(ids(state, BOB)).toEqual(['3', '4', '5']);
    expect(chatWith(state, BOB)).toMatchObject({
      historyLoaded: true,
      hasMoreHistory: true,
    });
  });

  test('invalidating history drops loaded messages but keeps unsent ones', () => {
    const state = run(
      start(),
      incoming('5'),
      { type: 'historyLoaded', contactId: BOB, messages: [], hasMore: false },
      {
        type: 'sendStarted',
        clientMessageId: 'client-1',
        recipientId: BOB,
        content: 'hello',
      },
      { type: 'historyInvalidated' },
    );
    expect(chatWith(state, BOB)).toMatchObject({
      messages: [],
      historyLoaded: false,
    });
    expect(chatWith(state, BOB).pending).toHaveLength(1);
  });
});

describe('unread counts', () => {
  test('rise for a chat that is not open', () => {
    const state = run(start(), incoming('1'), incoming('2'));
    expect(unread(state, BOB)).toBe(2);
    expect(unread(state, CAROL)).toBe(0);
  });

  test('do not rise for the open chat', () => {
    const state = run(
      start(),
      { type: 'chatOpened', contactId: BOB },
      incoming('1'),
      incoming('2', CAROL),
    );
    expect(unread(state, BOB)).toBe(0);
    expect(unread(state, CAROL)).toBe(1);
  });

  test('do not rise for my own message from another tab', () => {
    const state = run(
      start(),
      server({ type: 'message.new', message: message('1', ME, BOB) }),
    );
    expect(unread(state, BOB)).toBe(0);
  });

  test('are cleared when the chat is read', () => {
    const state = run(start(), incoming('1'), {
      type: 'chatRead',
      contactId: BOB,
    });
    expect(unread(state, BOB)).toBe(0);
  });

  test('follow a read done in another tab', () => {
    const state = run(
      start(),
      incoming('1'),
      incoming('2'),
      incoming('3'),
      server({
        type: 'message.status',
        senderId: BOB,
        recipientId: ME,
        upToMessageId: '2',
        status: 'read',
        timestamp: '2026-11-30T10:01:00.000Z',
      }),
    );
    expect(unread(state, BOB)).toBe(1);
  });
});

describe('message.status', () => {
  const sent = () =>
    run(
      start(),
      server({
        type: 'sync.result',
        hasMore: false,
        messages: [
          message('1', ME, BOB),
          message('2', BOB, ME),
          message('3', ME, BOB),
          message('4', ME, BOB),
        ],
      }),
    );
  const status = (statusName: 'delivered' | 'read', upToMessageId: string) =>
    server({
      type: 'message.status',
      senderId: ME,
      recipientId: BOB,
      upToMessageId,
      status: statusName,
      timestamp: '2026-11-30T10:01:00.000Z',
    });
  const at = '2026-11-30T10:01:00.000Z';

  test('delivered marks only my messages up to the id', () => {
    const messages = chatWith(
      run(sent(), status('delivered', '3')),
      BOB,
    ).messages;
    expect(messages.map((m) => m.deliveredAt)).toEqual([at, null, at, null]);
    expect(messages.map((m) => m.readAt)).toEqual([null, null, null, null]);
  });

  test('read marks them read, and delivered too', () => {
    const messages = chatWith(run(sent(), status('read', '3')), BOB).messages;
    expect(messages.map((m) => m.readAt)).toEqual([at, null, at, null]);
    expect(messages.map((m) => m.deliveredAt)).toEqual([at, null, at, null]);
  });

  test('an earlier delivered time is kept when read arrives', () => {
    const delivered = run(sent(), status('delivered', '1'));
    const read = run(
      delivered,
      server({
        type: 'message.status',
        senderId: ME,
        recipientId: BOB,
        upToMessageId: '1',
        status: 'read',
        timestamp: '2026-11-30T10:09:00.000Z',
      }),
    );
    expect(chatWith(read, BOB).messages[0]).toMatchObject({
      deliveredAt: at,
      readAt: '2026-11-30T10:09:00.000Z',
    });
  });
});

describe('presence, typing and connection', () => {
  test('presence updates the contact', () => {
    const state = run(
      start(),
      server({ type: 'presence', userId: BOB, isOnline: true }),
    );
    expect(state.contacts.map((c) => c.isOnline)).toEqual([true, false]);
  });

  test('presence seen before the contact list loads is applied to it', () => {
    const state = run(
      initialChatState(ME),
      { type: 'connection', status: 'online' },
      server({ type: 'presence', userId: BOB, isOnline: true }),
      {
        type: 'contactsLoaded',
        contacts: [contact(BOB, 'bob'), contact(CAROL, 'carol')],
      },
    );
    expect(state.contacts.map((c) => c.isOnline)).toEqual([true, false]);
  });

  test('typing is recorded per chat', () => {
    const typing = run(
      start(),
      server({ type: 'typing', senderId: BOB, isTyping: true }),
    );
    expect(chatWith(typing, BOB).isTyping).toBe(true);
    const stopped = run(
      typing,
      server({ type: 'typing', senderId: BOB, isTyping: false }),
    );
    expect(chatWith(stopped, BOB).isTyping).toBe(false);
  });

  test('typing clears when it expires without an update', () => {
    const state = run(
      start(),
      server({ type: 'typing', senderId: BOB, isTyping: true }),
      server({ type: 'typing', senderId: CAROL, isTyping: true }),
      { type: 'typingExpired', contactId: BOB },
    );
    expect(chatWith(state, BOB).isTyping).toBe(false);
    expect(chatWith(state, CAROL).isTyping).toBe(true);
  });

  test('typing clears when a message from that person arrives', () => {
    const state = run(
      start(),
      server({ type: 'typing', senderId: BOB, isTyping: true }),
      server({ type: 'typing', senderId: CAROL, isTyping: true }),
      incoming('5', BOB),
    );
    expect(chatWith(state, BOB).isTyping).toBe(false);
    expect(chatWith(state, CAROL).isTyping).toBe(true);
  });

  test('my own message from another tab does not clear their typing', () => {
    const state = run(
      start(),
      server({ type: 'typing', senderId: BOB, isTyping: true }),
      server({ type: 'message.new', message: message('5', ME, BOB) }),
    );
    expect(chatWith(state, BOB).isTyping).toBe(true);
  });

  test('typing clears when that person goes offline', () => {
    const state = run(
      start(),
      server({ type: 'presence', userId: BOB, isOnline: true }),
      server({ type: 'typing', senderId: BOB, isTyping: true }),
      server({ type: 'presence', userId: BOB, isOnline: false }),
    );
    expect(chatWith(state, BOB).isTyping).toBe(false);
  });

  test('presence follows someone signing in and out again', () => {
    const online = run(
      start(),
      server({ type: 'presence', userId: BOB, isOnline: true }),
    );
    expect(online.contacts[0]!.isOnline).toBe(true);
    const offline = run(
      online,
      server({ type: 'presence', userId: BOB, isOnline: false }),
    );
    expect(offline.contacts[0]!.isOnline).toBe(false);
  });

  test('the connection status is stored', () => {
    const state = run(start(), { type: 'connection', status: 'offline' });
    expect(state.connection).toBe('offline');
  });
});

describe('delivery ticks', () => {
  const at = '2026-11-30T10:05:00.000Z';

  test('an acked message with no receipts is sent', () => {
    expect(deliveryStatus(message('1', ME, BOB))).toBe('sent');
  });

  test('deliveredAt makes it delivered', () => {
    const delivered = { ...message('1', ME, BOB), deliveredAt: at };
    expect(deliveryStatus(delivered)).toBe('delivered');
  });

  test('readAt makes it read', () => {
    const read = { ...message('1', ME, BOB), deliveredAt: at, readAt: at };
    expect(deliveryStatus(read)).toBe('read');
  });

  test('status events move each of my messages along', () => {
    const status = (upToMessageId: string, value: 'delivered' | 'read') =>
      server({
        type: 'message.status',
        senderId: ME,
        recipientId: BOB,
        upToMessageId,
        status: value,
        timestamp: at,
      });
    const state = run(
      start(),
      {
        type: 'historyLoaded',
        contactId: BOB,
        hasMore: false,
        messages: [
          message('1', ME, BOB),
          message('2', ME, BOB),
          message('3', ME, BOB),
        ],
      },
      status('2', 'delivered'),
      status('1', 'read'),
    );
    expect(chatWith(state, BOB).messages.map(deliveryStatus)).toEqual([
      'read',
      'delivered',
      'sent',
    ]);
  });
});

describe('older pages', () => {
  const page = (messages: Message[], hasMore: boolean): ChatAction => ({
    type: 'historyLoaded',
    contactId: BOB,
    messages,
    hasMore,
  });

  test('an older page goes in above, in order and without duplicates', () => {
    const state = run(
      start(),
      page([message('99', BOB, ME), message('100', ME, BOB)], true),
      incoming('101'),
      // Overlaps the first page by one message.
      page(
        [message('8', BOB, ME), message('9', ME, BOB), message('99', BOB, ME)],
        true,
      ),
    );
    expect(ids(state, BOB)).toEqual(['8', '9', '99', '100', '101']);
  });

  test('hasMore follows the oldest page loaded', () => {
    const first = run(start(), page([message('50', BOB, ME)], true));
    expect(chatWith(first, BOB).hasMoreHistory).toBe(true);
    const second = run(first, page([message('49', BOB, ME)], false));
    expect(chatWith(second, BOB).hasMoreHistory).toBe(false);
  });

  test('an older page does not change the unread count', () => {
    const state = run(
      initialChatState(ME),
      { type: 'contactsLoaded', contacts: [contact(BOB, 'bob', 3)] },
      page([message('50', BOB, ME)], true),
      page([message('49', BOB, ME)], false),
    );
    expect(unread(state, BOB)).toBe(3);
  });
});

describe('total unread', () => {
  test('adds up every contact', () => {
    const state = run(initialChatState(ME), {
      type: 'contactsLoaded',
      contacts: [contact(BOB, 'bob', 2), contact(CAROL, 'carol', 3)],
    });
    expect(totalUnread(state)).toBe(5);
  });

  test('is zero with no contacts', () => {
    expect(totalUnread(initialChatState(ME))).toBe(0);
  });
});
