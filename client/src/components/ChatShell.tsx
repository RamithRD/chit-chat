import type { User } from '@chitchat/shared';
import { Alert, AppShell, ScrollArea, Stack } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { useEffect, useState } from 'react';
import { errorMessage, logout } from '../api';
import { chatWith, totalUnread } from '../chatState';
import { useChat } from '../useChat';
import { AppHeader } from './AppHeader';
import { ChatPanel } from './ChatPanel';
import { ConnectionBanner } from './ConnectionBanner';
import { ContactList } from './ContactList';
import { EmptyState } from './EmptyState';

const APP_TITLE = 'ChitChat';

type Props = { user: User; onSignedOut: () => void };

export function ChatShell({ user, onSignedOut }: Props) {
  const [navOpen, { toggle: toggleNav, close: closeNav }] =
    useDisclosure(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string>();
  const chat = useChat(user, onSignedOut);
  const { state } = chat;

  const openContact = state.contacts.find((c) => c.id === state.openChatId);

  // The count shows on the browser tab, where it can be seen while the user
  // is looking at another tab.
  const unread = totalUnread(state);
  useEffect(() => {
    document.title = unread > 0 ? `(${unread}) ${APP_TITLE}` : APP_TITLE;
  }, [unread]);
  // Signing out must not leave the last user's count on the login page.
  useEffect(() => {
    return () => {
      document.title = APP_TITLE;
    };
  }, []);

  async function handleLogout() {
    setLoggingOut(true);
    setLogoutError(undefined);
    try {
      await logout();
      onSignedOut();
    } catch (err) {
      // Stay signed in: the cookie is still valid, so showing the login form
      // would be undone by the next reload.
      setLogoutError(errorMessage(err));
      setLoggingOut(false);
    }
  }

  function handleSelect(contactId: string) {
    chat.selectChat(contactId);
    // On a phone the list covers the chat, so it steps aside.
    closeNav();
  }

  return (
    <AppShell
      header={{ height: 56 }}
      navbar={{
        width: 280,
        breakpoint: 'sm',
        collapsed: { mobile: !navOpen },
      }}
    >
      <AppShell.Header bg="dark.6">
        <AppHeader
          username={user.username}
          navOpen={navOpen}
          onToggleNav={toggleNav}
          loggingOut={loggingOut}
          onLogout={handleLogout}
        />
      </AppShell.Header>

      <AppShell.Navbar bg="dark.6">
        {/* The list can be longer than the screen, so it scrolls on its own. */}
        <AppShell.Section grow component={ScrollArea}>
          <ContactList
            contacts={state.contacts}
            openChatId={state.openChatId}
            error={chat.contactsError}
            onRetry={chat.reloadContacts}
            onSelect={handleSelect}
          />
        </AppShell.Section>
      </AppShell.Navbar>

      <AppShell.Main>
        {/* Exactly the height left under the header, so the message list
            scrolls inside it and the composer stays in view. */}
        <Stack gap={0} h="calc(100dvh - var(--app-shell-header-height))">
          <ConnectionBanner status={state.connection} />
          {logoutError && (
            <Alert color="red" title="Could not log out" m="md">
              {logoutError}
            </Alert>
          )}
          {openContact ? (
            <ChatPanel
              // A new chat starts with an empty composer and at the bottom.
              key={openContact.id}
              myId={user.id}
              contact={openContact}
              chat={chatWith(state, openContact.id)}
              onSend={(text) => chat.sendMessage(openContact.id, text)}
              onTyping={(isTyping) => chat.sendTyping(openContact.id, isTyping)}
              onRetry={(id) => chat.retryMessage(openContact.id, id)}
              onLoadEarlier={() => chat.loadEarlier(openContact.id)}
              onReloadHistory={() => chat.reloadHistory(openContact.id)}
            />
          ) : (
            <EmptyState
              title="No chat selected"
              hint="Pick someone from the list to start chatting."
            />
          )}
        </Stack>
      </AppShell.Main>
    </AppShell>
  );
}
