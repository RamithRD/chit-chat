import type { User } from '@chitchat/shared';
import { Alert, Center, Paper, Stack, Title } from '@mantine/core';
import { AuthForm } from './AuthForm';

type Props = {
  // Set when the session check on load failed for a reason other than
  // "not signed in", such as the server being unreachable.
  notice?: string;
  onSignedIn: (user: User) => void;
};

export function AuthScreen({ notice, onSignedIn }: Props) {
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
      </Stack>
    </Center>
  );
}
