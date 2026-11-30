import type { Contact } from '@chitchat/shared';
import {
  Alert,
  Button,
  Center,
  Divider,
  Loader,
  Stack,
  Title,
} from '@mantine/core';
import type { Chat } from '../chatState';
import { Composer } from './Composer';
import { MessageList } from './MessageList';

type Props = {
  myId: string;
  contact: Contact;
  chat: Chat;
  onSend: (text: string) => void;
  onRetry: (clientMessageId: string) => void;
  onReloadHistory: () => void;
};

export function ChatPanel({
  myId,
  contact,
  chat,
  onSend,
  onRetry,
  onReloadHistory,
}: Props) {
  return (
    <Stack gap={0} flex={1} mih={0}>
      <Title order={2} size="h5" px="md" py="sm">
        {contact.username}
      </Title>
      <Divider />

      {chat.historyError && (
        <Alert color="red" title="Could not load this chat" m="md">
          <Stack gap="xs" align="flex-start">
            {chat.historyError}
            <Button size="xs" variant="default" onClick={onReloadHistory}>
              Try again
            </Button>
          </Stack>
        </Alert>
      )}

      {chat.historyLoaded || chat.historyError ? (
        <MessageList
          myId={myId}
          messages={chat.messages}
          pending={chat.pending}
          onRetry={onRetry}
        />
      ) : (
        <Center flex={1}>
          <Loader aria-label="Loading messages" />
        </Center>
      )}

      <Divider />
      <Composer contactName={contact.username} onSend={onSend} />
    </Stack>
  );
}
