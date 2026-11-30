// Wires the socket to the reducer, and does the things that need both:
// loading contacts and history, and telling the server what was received
// and read. Components only render the state and call these functions.

import {
  MAX_CONTENT_LENGTH,
  TYPING_TIMEOUT_MS,
  type Message,
  type MessageSend,
  type ServerEvent,
  type User,
} from '@chitchat/shared';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import {
  errorMessage,
  fetchHistory,
  isSignedOut,
  listContacts,
  me,
} from './api';
import { chatReducer, chatWith, initialChatState } from './chatState';
import { compareIds } from './ids';
import { createChatSocket, type ChatSocket } from './socket';

// The highest id among the contact's messages that still need the given
// receipt, or null when there is nothing to report.
function highestWithout(
  messages: Message[],
  contactId: string,
  field: 'deliveredAt' | 'readAt',
): string | null {
  let highest: string | null = null;
  for (const message of messages) {
    if (message.senderId !== contactId || message[field] !== null) continue;
    if (highest === null || compareIds(message.id, highest) > 0) {
      highest = message.id;
    }
  }
  return highest;
}

function useTabVisible(): boolean {
  const [visible, setVisible] = useState(
    () => document.visibilityState === 'visible',
  );
  useEffect(() => {
    const update = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  return visible;
}

export function useChat(user: User, onSignedOut: () => void) {
  const [state, dispatch] = useReducer(chatReducer, user.id, initialChatState);
  const [contactsError, setContactsError] = useState<string>();
  const tabVisible = useTabVisible();

  const socketRef = useRef<ChatSocket | null>(null);
  // Counts successful opens. A history request notes it when it starts, to
  // tell on arrival whether the connection was replaced in the meantime.
  const openCount = useRef(0);
  const loadingHistory = useRef(new Set<string>());
  // The last receipt sent per contact, so the same one is not sent on
  // every render.
  const deliveredUpTo = useRef(new Map<string, string>());
  const readUpTo = useRef(new Map<string, string>());
  // One running timer per contact who is typing.
  const typingTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  // Callbacks registered once with the socket need the latest values.
  const stateRef = useRef(state);
  const onSignedOutRef = useRef(onSignedOut);
  useEffect(() => {
    stateRef.current = state;
    onSignedOutRef.current = onSignedOut;
  });

  const loadContacts = useCallback(async () => {
    try {
      const contacts = await listContacts();
      dispatch({ type: 'contactsLoaded', contacts });
      setContactsError(undefined);
    } catch (err) {
      if (isSignedOut(err)) return onSignedOutRef.current();
      setContactsError(errorMessage(err));
    }
  }, []);

  const loadHistory = useCallback(async (contactId: string) => {
    if (loadingHistory.current.has(contactId)) return;
    loadingHistory.current.add(contactId);
    const openCountAtStart = openCount.current;
    try {
      const page = await fetchHistory(contactId);
      // The connection was replaced while this was on its way. Messages
      // sent in between may be in neither this page nor the live stream,
      // so the page is thrown away and asked for again.
      if (openCount.current !== openCountAtStart) {
        loadingHistory.current.delete(contactId);
        void loadHistory(contactId);
        return;
      }
      dispatch({
        type: 'historyLoaded',
        contactId,
        messages: page.messages,
        hasMore: page.hasMore,
      });
    } catch (err) {
      if (isSignedOut(err)) return onSignedOutRef.current();
      dispatch({
        type: 'historyFailed',
        contactId,
        detail: errorMessage(err),
      });
    } finally {
      loadingHistory.current.delete(contactId);
    }
  }, []);

  // The oldest page before the ones already loaded. Rejects when the
  // request fails, so the button that asked can show it.
  const loadEarlier = useCallback(async (contactId: string) => {
    const oldest = chatWith(stateRef.current, contactId).messages[0];
    if (!oldest) return;
    try {
      const page = await fetchHistory(contactId, oldest.id);
      // The chat was emptied and reloaded while this was on its way (see
      // historyInvalidated). The page no longer joins up with what is
      // shown, so it is dropped.
      const oldestNow = chatWith(stateRef.current, contactId).messages[0];
      if (oldestNow?.id !== oldest.id) return;
      dispatch({
        type: 'historyLoaded',
        contactId,
        messages: page.messages,
        hasMore: page.hasMore,
      });
    } catch (err) {
      if (isSignedOut(err)) return onSignedOutRef.current();
      throw err;
    }
  }, []);

  // One socket for as long as the user is signed in.
  useEffect(() => {
    const timers = typingTimers.current;

    // The "stopped typing" event can be lost, for example when the other
    // person closes their laptop. Without this the indicator would stay
    // on for good.
    function restartTypingTimer(contactId: string, isTyping: boolean) {
      clearTimeout(timers.get(contactId));
      timers.delete(contactId);
      if (!isTyping) return;
      const timer = setTimeout(() => {
        timers.delete(contactId);
        dispatch({ type: 'typingExpired', contactId });
      }, TYPING_TIMEOUT_MS);
      timers.set(contactId, timer);
    }

    function onEvent(event: ServerEvent) {
      dispatch({ type: 'server', event });
      if (event.type === 'typing') {
        restartTypingTimer(event.senderId, event.isTyping);
      }

      // Someone this tab has never heard of: they registered after the
      // contact list was loaded. Fetching it again makes them appear.
      const known = (id: string) =>
        id === user.id || stateRef.current.contacts.some((c) => c.id === id);
      if (event.type === 'presence' && !known(event.userId)) {
        void loadContacts();
      }
      if (event.type === 'message.new' && !known(event.message.senderId)) {
        void loadContacts();
      }
    }

    const socket = createChatSocket({
      onEvent,
      onStatus: (status) => {
        dispatch({ type: 'connection', status });
        if (status !== 'offline') return;
        // The connection also drops when the session has expired, and then
        // every reconnect would be refused. One cheap request tells apart
        // "the server is away" from "you are signed out".
        me()
          .then((current) => {
            if (current === null) onSignedOutRef.current();
          })
          .catch(() => {});
      },
      onOpen: ({ synced }) => {
        openCount.current += 1;
        // Receipts sent just before a drop may not have arrived. Forgetting
        // them makes the effect below send them again; the server ignores
        // the ones it already has.
        deliveredUpTo.current.clear();
        readUpTo.current.clear();
        // Without a sync there is no way to fill in what was missed while
        // offline, so loaded chats are fetched fresh.
        if (!synced) dispatch({ type: 'historyInvalidated' });
        // The socket is open before this request is made, so no presence
        // change can fall between the two.
        void loadContacts();
      },
      onSendFailed: (clientMessageId, detail) =>
        dispatch({ type: 'sendFailed', clientMessageId, detail }),
      onSignedOut: () => onSignedOutRef.current(),
    });
    socketRef.current = socket;
    return () => {
      socket.close();
      socketRef.current = null;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, [user.id, loadContacts]);

  // Load the open chat's history the first time, once there is a connection
  // to receive whatever comes after it.
  const openChatId = state.openChatId;
  const openChat = openChatId ? chatWith(state, openChatId) : null;
  const needsHistory =
    openChatId !== null &&
    state.connection === 'online' &&
    openChat !== null &&
    !openChat.historyLoaded &&
    openChat.historyError === undefined;
  useEffect(() => {
    if (needsHistory && openChatId) void loadHistory(openChatId);
  }, [needsHistory, openChatId, loadHistory]);

  // Receipts: tell the server what has reached this tab, and what the user
  // has actually looked at.
  useEffect(() => {
    const socket = socketRef.current;
    if (!socket || state.connection !== 'online') return;

    for (const [contactId, chat] of Object.entries(state.chats)) {
      const highest = highestWithout(chat.messages, contactId, 'deliveredAt');
      const sent = deliveredUpTo.current.get(contactId);
      if (highest === null) continue;
      if (sent !== undefined && compareIds(highest, sent) <= 0) continue;
      const ok = socket.send({
        type: 'message.delivered',
        senderId: contactId,
        upToMessageId: highest,
      });
      if (ok) deliveredUpTo.current.set(contactId, highest);
    }

    // "Read" needs the chat on screen in a tab the user can see. A message
    // arriving in a background tab stays unread until they come back.
    if (!state.openChatId || !tabVisible) return;
    const contactId = state.openChatId;
    const chat = chatWith(state, contactId);
    if (!chat.historyLoaded) return;

    const highest = highestWithout(chat.messages, contactId, 'readAt');
    const sent = readUpTo.current.get(contactId);
    if (
      highest !== null &&
      (sent === undefined || compareIds(highest, sent) > 0)
    ) {
      const ok = socket.send({
        type: 'message.read',
        senderId: contactId,
        upToMessageId: highest,
      });
      if (ok) readUpTo.current.set(contactId, highest);
    }
    const contact = state.contacts.find((c) => c.id === contactId);
    if (contact && contact.unreadCount > 0) {
      dispatch({ type: 'chatRead', contactId });
    }
  }, [state, tabVisible]);

  const selectChat = useCallback((contactId: string) => {
    dispatch({ type: 'chatOpened', contactId });
  }, []);

  const sendMessage = useCallback((recipientId: string, text: string) => {
    const content = text.trim();
    if (content.length < 1 || content.length > MAX_CONTENT_LENGTH) return;
    const event: MessageSend = {
      type: 'message.send',
      // Made here, once. Every resend of this message carries the same id,
      // which is how the server knows it is not a new one.
      clientMessageId: crypto.randomUUID(),
      recipientId,
      content,
    };
    // Shown as "Sending…" straight away, before the server has answered.
    dispatch({
      type: 'sendStarted',
      clientMessageId: event.clientMessageId,
      recipientId,
      content,
    });
    socketRef.current?.sendMessage(event);
  }, []);

  // Best effort: dropped when offline, like every typing event.
  const sendTyping = useCallback((recipientId: string, isTyping: boolean) => {
    socketRef.current?.send({ type: 'typing', recipientId, isTyping });
  }, []);

  const retryMessage = useCallback(
    (recipientId: string, clientMessageId: string) => {
      const pending = chatWith(stateRef.current, recipientId).pending.find(
        (p) => p.clientMessageId === clientMessageId,
      );
      if (!pending) return;
      dispatch({ type: 'sendRetried', clientMessageId });
      socketRef.current?.sendMessage({
        type: 'message.send',
        clientMessageId,
        recipientId,
        content: pending.content,
      });
    },
    [],
  );

  return {
    state,
    contactsError,
    reloadContacts: loadContacts,
    reloadHistory: loadHistory,
    loadEarlier,
    selectChat,
    sendMessage,
    sendTyping,
    retryMessage,
  };
}
