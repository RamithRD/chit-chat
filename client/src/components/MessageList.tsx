import type { Message } from '@chitchat/shared';
import { ScrollArea, Stack } from '@mantine/core';
import { useLayoutEffect, useRef } from 'react';
import type { PendingMessage } from '../chatState';
import { EarlierButton } from './EarlierButton';
import { EmptyState } from './EmptyState';
import { MessageBubble } from './MessageBubble';
import { MessageFooter } from './MessageFooter';
import { PendingFooter } from './PendingFooter';

// How close to the end still counts as "at the bottom".
const NEAR_BOTTOM_PX = 80;

type Props = {
  myId: string;
  contactName: string;
  messages: Message[];
  pending: PendingMessage[];
  hasMoreHistory: boolean;
  onLoadEarlier: () => Promise<void>;
  onRetry: (clientMessageId: string) => void;
};

export function MessageList({
  myId,
  contactName,
  messages,
  pending,
  hasMoreHistory,
  onLoadEarlier,
  onRetry,
}: Props) {
  const viewport = useRef<HTMLDivElement>(null);
  // Starts true so a chat opens at its newest message.
  const nearBottom = useRef(true);
  // The list as it was before the latest change, to tell what the change
  // was and to put the scroll back where the user had it.
  const before = useRef<{ firstId?: string; top: number; height: number }>({
    top: 0,
    height: 0,
  });

  function rememberPosition() {
    const el = viewport.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    nearBottom.current = distance < NEAR_BOTTOM_PX;
    before.current.top = el.scrollTop;
    before.current.height = el.scrollHeight;
  }

  const firstId = messages[0]?.id;
  const itemCount = messages.length + pending.length;
  // A layout effect, so the scroll is corrected before the browser paints
  // and the list never visibly jumps.
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const was = before.current;
    if (was.firstId !== undefined && firstId !== was.firstId) {
      // An older page went in above. The same messages stay under the
      // user's eyes if the scroll moves down by the height that was added.
      el.scrollTop = was.top + (el.scrollHeight - was.height);
    } else if (nearBottom.current) {
      // Follow new messages only for someone already reading the latest
      // ones. Someone who scrolled up to read back is left where they are.
      el.scrollTop = el.scrollHeight;
    }
    before.current = { firstId, top: el.scrollTop, height: el.scrollHeight };
  }, [firstId, itemCount]);

  if (itemCount === 0) {
    return (
      <EmptyState
        title="No messages yet"
        hint={`Say hello to ${contactName}.`}
      />
    );
  }

  return (
    <ScrollArea
      flex={1}
      mih={0}
      viewportRef={viewport}
      onScrollPositionChange={rememberPosition}
    >
      <Stack gap="xs" p="md">
        {hasMoreHistory && <EarlierButton onLoad={onLoadEarlier} />}
        <Stack gap="xs" role="log" aria-label="Messages">
          {messages.map((message) => (
            <MessageBubble
              key={message.id}
              mine={message.senderId === myId}
              content={message.content}
              footer={
                <MessageFooter
                  message={message}
                  mine={message.senderId === myId}
                />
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
      </Stack>
    </ScrollArea>
  );
}
