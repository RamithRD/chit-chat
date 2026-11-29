import type { User } from '@chitchat/shared';
import { Alert, AppShell, Center, Stack, Text } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { useState } from 'react';
import { errorMessage, logout } from '../api';
import { AppHeader } from './AppHeader';

type Props = { user: User; onSignedOut: () => void };

export function ChatShell({ user, onSignedOut }: Props) {
  const [navOpen, { toggle: toggleNav }] = useDisclosure(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string>();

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

  return (
    <AppShell
      header={{ height: 56 }}
      navbar={{
        width: 280,
        breakpoint: 'sm',
        collapsed: { mobile: !navOpen },
      }}
      padding="md"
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

      <AppShell.Navbar bg="dark.6" p="md">
        <Text c="dimmed" size="sm">
          People will be listed here.
        </Text>
      </AppShell.Navbar>

      <AppShell.Main>
        <Stack>
          {logoutError && (
            <Alert color="red" title="Could not log out">
              {logoutError}
            </Alert>
          )}
          <Center mih="50dvh">
            <Text c="dimmed">Your conversation will appear here.</Text>
          </Center>
        </Stack>
      </AppShell.Main>
    </AppShell>
  );
}
