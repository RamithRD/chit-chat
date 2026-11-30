import type { Message } from '@chitchat/shared';
import { Group, Text } from '@mantine/core';
import { deliveryStatus, type DeliveryStatus } from '../chatState';
import { formatTime } from '../time';

// Text characters rather than icons. The label is what a screen reader
// says in place of the ticks.
const TICKS: Record<DeliveryStatus, { text: string; label: string }> = {
  sent: { text: '✓', label: 'Sent' },
  delivered: { text: '✓✓', label: 'Delivered' },
  read: { text: '✓✓', label: 'Read' },
};

type Props = { message: Message; mine: boolean };

// The line under a message the server has saved: its time, and on the
// user's own messages how far it has got.
export function MessageFooter({ message, mine }: Props) {
  const status = deliveryStatus(message);
  return (
    <Group gap={4}>
      <Text size="xs" c="dimmed">
        {formatTime(message.createdAt)}
      </Text>
      {mine && (
        <Text
          size="xs"
          role="img"
          aria-label={TICKS[status].label}
          // The lighter accent shade: the main one is too dim for thin
          // strokes on the dark page.
          c={status === 'read' ? 'vscode.4' : 'dimmed'}
        >
          {TICKS[status].text}
        </Text>
      )}
    </Group>
  );
}
