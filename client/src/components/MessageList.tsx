import type { Message } from '@chitchat/shared';
import { ScrollArea, Stack, Text } from '@mantine/core';
import { useEffect, useRef } from 'react';
import type { PendingMessage } from '../chatState';
import { MessageBubble } from './MessageBubble';
import { PendingFooter } from './PendingFooter';

// How close to the end still counts as "at the bottom".
const NEAR_BOTTOM_PX = 80;

function timeOf(iso: string): string {
  return new Date(iso).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
}

type Props = {
  myId: string;
  messages: Message[];
  pending: PendingMessage[];
  onRetry: (clientMessageId: string) => void;
};

export function MessageList({ myId, messages, pending, onRetry }: Props) {
  const viewport = useRef<HTMLDivElement>(null);
  // Starts true so a chat opens at its newest message.
  const nearBottom = useRef(true);

  function rememberPosition() {
    const el = viewport.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    nearBottom.current = distance < NEAR_BOTTOM_PX;
  }

  // Follow new messages only for someone already reading the latest ones.
  // Someone who scrolled up to read back is left where they are.
  const itemCount = messages.length + pending.length;
  useEffect(() => {
    const el = viewport.current;
    if (el && nearBottom.current) el.scrollTop = el.scrollHeight;
  }, [itemCount]);

  if (itemCount === 0) {
    return (
      <Text c="dimmed" size="sm" ta="center" flex={1} pt="xl">
        No messages yet. Say hello.
      </Text>
    );
  }

  return (
    <ScrollArea
      flex={1}
      mih={0}
      viewportRef={viewport}
      onScrollPositionChange={rememberPosition}
    >
      <Stack gap="xs" p="md" role="log" aria-label="Messages">
        {messages.map((message) => (
          <MessageBubble
            key={message.id}
            mine={message.senderId === myId}
            content={message.content}
            footer={
              <Text size="xs" c="dimmed">
                {timeOf(message.createdAt)}
              </Text>
            }
          />
        ))}
        {pending.map((item) => (
          <MessageBubble
            key={item.clientMessageId}
            mine
            content={item.content}
            footer={
              <PendingFooter
                pending={item}
                onRetry={() => onRetry(item.clientMessageId)}
              />
            }
          />
        ))}
      </Stack>
    </ScrollArea>
  );
}
