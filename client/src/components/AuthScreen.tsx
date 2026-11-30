import type { User } from '@chitchat/shared';
import { Alert, Center, Paper, Stack, Title } from '@mantine/core';
import { useEffect, useState } from 'react';
import { fetchDemoLogin, type DemoLogin } from '../api';
import { AuthForm } from './AuthForm';
import { DemoHint } from './DemoHint';

type Props = {
  // Set when the session check on load failed for a reason other than
  // "not signed in", such as the server being unreachable.
  notice?: string;
  onSignedIn: (user: User) => void;
};

export function AuthScreen({ notice, onSignedIn }: Props) {
  const [demoLogin, setDemoLogin] = useState<DemoLogin | null>(null);
  useEffect(() => {
    let cancelled = false;
    void fetchDemoLogin().then((demo) => {
      if (!cancelled) setDemoLogin(demo);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <Center mih="100dvh" p="md">
      <Stack w="100%" maw={400}>
        <Title order={1} ta="center">
          ChitChat
        </Title>
        {notice && (
          <Alert color="red" title="Something went wrong">
            {notice}
          </Alert>
        )}
        <Paper withBorder p="lg" radius="md">
          <AuthForm onSignedIn={onSignedIn} />
        </Paper>
        {demoLogin && <DemoHint demoLogin={demoLogin} />}
      </Stack>
    </Center>
  );
}
