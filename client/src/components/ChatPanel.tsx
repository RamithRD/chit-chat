import type { Contact } from '@chitchat/shared';
import {
  Alert,
  Button,
  Center,
  Divider,
  Group,
  Loader,
  Stack,
  Text,
  Title,
} from '@mantine/core';
import type { Chat } from '../chatState';
import { Composer } from './Composer';
import { MessageList } from './MessageList';
import { PresenceDot } from './PresenceDot';

type Props = {
  myId: string;
  contact: Contact;
  chat: Chat;
  onSend: (text: string) => void;
  onTyping: (isTyping: boolean) => void;
  onRetry: (clientMessageId: string) => void;
  onReloadHistory: () => void;
  onLoadEarlier: () => Promise<void>;
};

export function ChatPanel({
  myId,
  contact,
  chat,
  onSend,
  onTyping,
  onRetry,
  onReloadHistory,
  onLoadEarlier,
}: Props) {
  return (
    <Stack gap={0} flex={1} mih={0}>
      <Stack gap={0} px="md" py="xs">
        <Group gap="xs" wrap="nowrap">
          <PresenceDot isOnline={contact.isOnline} />
          <Title order={2} size="h5" lineClamp={1}>
            {contact.username}
          </Title>
        </Group>
        {/* Always there, with a fixed height, so the messages below do not
            jump each time the other person starts or stops typing. */}
        <Text size="xs" c="dimmed" h={18} aria-live="polite">
          {chat.isTyping && `${contact.username} is typing…`}
        </Text>
      </Stack>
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
          contactName={contact.username}
          messages={chat.messages}
          pending={chat.pending}
          hasMoreHistory={chat.hasMoreHistory}
          onLoadEarlier={onLoadEarlier}
          onRetry={onRetry}
        />
      ) : (
        <Center flex={1}>
          <Loader aria-label="Loading messages" />
        </Center>
      )}

      <Divider />
      <Composer
        contactName={contact.username}
        onSend={onSend}
        onTyping={onTyping}
      />
    </Stack>
  );
}
