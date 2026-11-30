import type { User } from '@chitchat/shared';
import {
  Alert,
  AppShell,
  Center,
  ScrollArea,
  Stack,
  Text,
} from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { useState } from 'react';
import { errorMessage, logout } from '../api';
import { chatWith } from '../chatState';
import { useChat } from '../useChat';
import { AppHeader } from './AppHeader';
import { ChatPanel } from './ChatPanel';
import { ConnectionBanner } from './ConnectionBanner';
import { ContactList } from './ContactList';

type Props = { user: User; onSignedOut: () => void };

export function ChatShell({ user, onSignedOut }: Props) {
  const [navOpen, { toggle: toggleNav, close: closeNav }] =
    useDisclosure(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string>();
  const chat = useChat(user, onSignedOut);
  const { state } = chat;

  const openContact = state.contacts.find((c) => c.id === state.openChatId);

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
              onRetry={(id) => chat.retryMessage(openContact.id, id)}
              onReloadHistory={() => chat.reloadHistory(openContact.id)}
            />
          ) : (
            <Center flex={1}>
              <Text c="dimmed">Choose someone to chat with.</Text>
            </Center>
          )}
        </Stack>
      </AppShell.Main>
    </AppShell>
  );
}
