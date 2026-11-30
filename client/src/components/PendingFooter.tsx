import { Button, Group, Text } from '@mantine/core';
import type { PendingMessage } from '../chatState';

type Props = { pending: PendingMessage; onRetry: () => void };

export function PendingFooter({ pending, onRetry }: Props) {
  if (pending.status === 'sending') {
    return (
      <Text size="xs" c="dimmed">
        Sending…
      </Text>
    );
  }
  return (
    <Group gap="xs">
      <Text size="xs" c="red.5" role="alert">
        Not sent. {pending.error}
      </Text>
      <Button size="compact-xs" variant="default" onClick={onRetry}>
        Retry
      </Button>
    </Group>
  );
}
