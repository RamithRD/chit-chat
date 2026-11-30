// Everything the chat screen shows, and how each event changes it. A pure
// reducer: no React and no network, so it can be tested with plain objects.

import type { Contact, Message, ServerEvent } from '@chitchat/shared';
import { compareIds } from './ids';
import type { ConnectionStatus } from './socket';

// A message the user has sent that the server has not acked yet.
export type PendingMessage = {
  clientMessageId: string;
  content: string;
  status: 'sending' | 'failed';
  // The server's reason, shown next to a failed message.
  error?: string;
};

export type Chat = {
  // Sorted by id, with no id twice.
  messages: Message[];
  // In the order they were sent. Shown after the real messages.
  pending: PendingMessage[];
  historyLoaded: boolean;
  hasMoreHistory: boolean;
  historyError?: string;
  isTyping: boolean;
};

export type ChatState = {
  myId: string;
  connection: ConnectionStatus;
  contacts: Contact[];
  // Presence events seen on the current connection. They are applied on top
  // of the contact list when it loads, because an event can arrive while
  // that request is still on its way back.
  presence: Record<string, boolean>;
  // Keyed by the other user's id.
  chats: Record<string, Chat>;
  openChatId: string | null;
};

export type ChatAction =
  | { type: 'server'; event: ServerEvent }
  | { type: 'connection'; status: ConnectionStatus }
  | { type: 'contactsLoaded'; contacts: Contact[] }
  | { type: 'chatOpened'; contactId: string }
  | { type: 'chatRead'; contactId: string }
  | {
      type: 'historyLoaded';
      contactId: string;
      messages: Message[];
      hasMore: boolean;
    }
  | { type: 'historyFailed'; contactId: string; detail: string }
  | { type: 'historyInvalidated' }
  | { type: 'typingExpired'; contactId: string }
  | {
      type: 'sendStarted';
      clientMessageId: string;
      recipientId: string;
      content: string;
    }
  | { type: 'sendFailed'; clientMessageId: string; detail: string }
  | { type: 'sendRetried'; clientMessageId: string };

const EMPTY_CHAT: Chat = {
  messages: [],
  pending: [],
  historyLoaded: false,
  hasMoreHistory: false,
  isTyping: false,
};

export function initialChatState(myId: string): ChatState {
  return {
    myId,
    connection: 'connecting',
    contacts: [],
    presence: {},
    chats: {},
    openChatId: null,
  };
}

export function chatWith(state: ChatState, contactId: string): Chat {
  return state.chats[contactId] ?? EMPTY_CHAT;
}

export type DeliveryStatus = 'sent' | 'delivered' | 'read';

// How far one of the user's own messages has got. Anything in `messages`
// has been acked, so "sent" is the least it can be.
export function deliveryStatus(message: Message): DeliveryStatus {
  if (message.readAt !== null) return 'read';
  if (message.deliveredAt !== null) return 'delivered';
  return 'sent';
}

export function totalUnread(state: ChatState): number {
  let total = 0;
  for (const contact of state.contacts) total += contact.unreadCount;
  return total;
}

function updateChat(
  state: ChatState,
  contactId: string,
  change: (chat: Chat) => Chat,
): ChatState {
  const chat = change(chatWith(state, contactId));
  return { ...state, chats: { ...state.chats, [contactId]: chat } };
}

function updateContact(
  state: ChatState,
  contactId: string,
  change: (contact: Contact) => Contact,
): ChatState {
  const contacts = state.contacts.map((contact) =>
    contact.id === contactId ? change(contact) : contact,
  );
  return { ...state, contacts };
}

// The same message can arrive more than once: live and again in a sync, or
// in a sync and again in a history page. Keeping one copy per id is what
// makes it safe for the server to resend rather than risk losing one.
function mergeMessages(existing: Message[], incoming: Message[]): Message[] {
  const byId = new Map<string, Message>();
  for (const message of existing) byId.set(message.id, message);
  for (const message of incoming) {
    const known = byId.get(message.id);
    if (!known) {
      byId.set(message.id, message);
      continue;
    }
    // Same message; a later copy may carry timestamps the first did not.
    byId.set(message.id, {
      ...known,
      deliveredAt: known.deliveredAt ?? message.deliveredAt,
      readAt: known.readAt ?? message.readAt,
    });
  }
  return [...byId.values()].sort((a, b) => compareIds(a.id, b.id));
}

// A chat is filed under the other person, whoever sent the message.
function contactOf(state: ChatState, message: Message): string {
  return message.senderId === state.myId
    ? message.recipientId
    : message.senderId;
}

function addMessages(state: ChatState, messages: Message[]): ChatState {
  let next = state;
  for (const message of messages) {
    next = updateChat(next, contactOf(next, message), (chat) => ({
      ...chat,
      messages: mergeMessages(chat.messages, [message]),
    }));
  }
  return next;
}

function findPending(
  state: ChatState,
  clientMessageId: string,
): { contactId: string; pending: PendingMessage } | null {
  for (const [contactId, chat] of Object.entries(state.chats)) {
    const pending = chat.pending.find(
      (p) => p.clientMessageId === clientMessageId,
    );
    if (pending) return { contactId, pending };
  }
  return null;
}

function updatePending(
  state: ChatState,
  clientMessageId: string,
  change: (pending: PendingMessage) => PendingMessage,
): ChatState {
  const found = findPending(state, clientMessageId);
  if (!found) return state;
  return updateChat(state, found.contactId, (chat) => ({
    ...chat,
    pending: chat.pending.map((p) =>
      p.clientMessageId === clientMessageId ? change(p) : p,
    ),
  }));
}

function applyServerEvent(state: ChatState, event: ServerEvent): ChatState {
  switch (event.type) {
    case 'message.ack': {
      const found = findPending(state, event.clientMessageId);
      // A second ack for a resend the first ack already settled.
      if (!found) return state;
      const { contactId, pending } = found;
      const message: Message = {
        id: event.messageId,
        senderId: state.myId,
        recipientId: contactId,
        content: pending.content,
        createdAt: event.createdAt,
        deliveredAt: null,
        readAt: null,
      };
      return updateChat(state, contactId, (chat) => ({
        ...chat,
        pending: chat.pending.filter(
          (p) => p.clientMessageId !== event.clientMessageId,
        ),
        messages: mergeMessages(chat.messages, [message]),
      }));
    }

    case 'message.new': {
      const { message } = event;
      const contactId = contactOf(state, message);
      const isKnown = chatWith(state, contactId).messages.some(
        (m) => m.id === message.id,
      );
      const isIncoming = message.senderId !== state.myId;
      let next = addMessages(state, [message]);
      if (isIncoming) {
        // They have finished typing this one. The "stopped" event may come
        // a moment later, or be lost.
        next = updateChat(next, contactId, (chat) => ({
          ...chat,
          isTyping: false,
        }));
      }
      // Counted once, and only when the user is not looking at that chat.
      if (isKnown || !isIncoming || contactId === state.openChatId) {
        return next;
      }
      return updateContact(next, contactId, (contact) => ({
        ...contact,
        unreadCount: contact.unreadCount + 1,
      }));
    }

    case 'sync.result':
      // Unread counts are not touched here. The contact list is fetched
      // again after every reconnect and already counts these messages.
      return addMessages(state, event.messages);

    case 'message.status': {
      const iAmSender = event.senderId === state.myId;
      const contactId = iAmSender ? event.recipientId : event.senderId;
      const next = updateChat(state, contactId, (chat) => ({
        ...chat,
        messages: chat.messages.map((message) => {
          if (message.senderId !== event.senderId) return message;
          if (compareIds(message.id, event.upToMessageId) > 0) return message;
          if (event.status === 'delivered') {
            return {
              ...message,
              deliveredAt: message.deliveredAt ?? event.timestamp,
            };
          }
          return {
            ...message,
            // Read implies delivered, and the server sends only "read".
            deliveredAt: message.deliveredAt ?? event.timestamp,
            readAt: message.readAt ?? event.timestamp,
          };
        }),
      }));
      // "Read" about messages sent to me means another of my tabs read
      // them, so this tab's unread badge follows.
      if (iAmSender || event.status !== 'read') return next;
      const stillUnread = chatWith(next, contactId).messages.filter(
        (m) => m.senderId === contactId && m.readAt === null,
      ).length;
      return updateContact(next, contactId, (contact) => ({
        ...contact,
        unreadCount: stillUnread,
      }));
    }

    case 'typing':
      return updateChat(state, event.senderId, (chat) => ({
        ...chat,
        isTyping: event.isTyping,
      }));

    case 'presence': {
      const presence = { ...state.presence, [event.userId]: event.isOnline };
      let next = updateContact({ ...state, presence }, event.userId, (c) => ({
        ...c,
        isOnline: event.isOnline,
      }));
      // Someone who left cannot send the "stopped typing" event any more.
      if (!event.isOnline && chatWith(next, event.userId).isTyping) {
        next = updateChat(next, event.userId, (chat) => ({
          ...chat,
          isTyping: false,
        }));
      }
      return next;
    }

    case 'error':
      // The socket decides whether an error ends a send or is retried, and
      // reports the ones that end it as a sendFailed action.
      return state;

    default: {
      // A new ServerEvent type makes this line a compile error, so it
      // cannot be forgotten here.
      const unhandled: never = event;
      return unhandled;
    }
  }
}

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case 'server':
      return applyServerEvent(state, action.event);

    case 'connection': {
      if (action.status !== 'online') {
        return { ...state, connection: action.status };
      }
      // A new connection starts with a fresh list of who is online.
      return { ...state, connection: 'online', presence: {} };
    }

    case 'contactsLoaded': {
      const contacts = action.contacts.map((contact) => ({
        ...contact,
        isOnline: state.presence[contact.id] ?? contact.isOnline,
      }));
      return { ...state, contacts };
    }

    case 'chatOpened':
      return { ...state, openChatId: action.contactId };

    case 'chatRead':
      return updateContact(state, action.contactId, (contact) => ({
        ...contact,
        unreadCount: 0,
      }));

    case 'historyLoaded':
      return updateChat(state, action.contactId, (chat) => ({
        ...chat,
        messages: mergeMessages(chat.messages, action.messages),
        historyLoaded: true,
        hasMoreHistory: action.hasMore,
        historyError: undefined,
      }));

    case 'historyFailed':
      return updateChat(state, action.contactId, (chat) => ({
        ...chat,
        historyError: action.detail,
      }));

    case 'historyInvalidated': {
      // What was loaded may have a gap that cannot be filled in, so it is
      // dropped and fetched again. Unsent messages are kept.
      const chats: Record<string, Chat> = {};
      for (const [contactId, chat] of Object.entries(state.chats)) {
        chats[contactId] = { ...EMPTY_CHAT, pending: chat.pending };
      }
      return { ...state, chats };
    }

    case 'typingExpired':
      return updateChat(state, action.contactId, (chat) => ({
        ...chat,
        isTyping: false,
      }));

    case 'sendStarted':
      return updateChat(state, action.recipientId, (chat) => ({
        ...chat,
        pending: [
          ...chat.pending,
          {
            clientMessageId: action.clientMessageId,
            content: action.content,
            status: 'sending',
          },
        ],
      }));

    case 'sendFailed':
      return updatePending(state, action.clientMessageId, (pending) => ({
        ...pending,
        status: 'failed',
        error: action.detail,
      }));

    case 'sendRetried':
      return updatePending(state, action.clientMessageId, (pending) => ({
        ...pending,
        status: 'sending',
        error: undefined,
      }));
  }
}
