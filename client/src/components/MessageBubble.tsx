import { Paper, Stack, Text } from '@mantine/core';
import type { ReactNode } from 'react';

type Props = {
  mine: boolean;
  content: string;
  // The line under the bubble: a time, "Sending…", or an error with Retry.
  footer: ReactNode;
};

export function MessageBubble({ mine, content, footer }: Props) {
  return (
    <Stack gap={2} align={mine ? 'flex-end' : 'flex-start'}>
      <Paper
        px="sm"
        py={6}
        radius="md"
        maw="75%"
        bg={mine ? 'vscode.6' : 'dark.5'}
        c={mine ? 'white' : undefined}
      >
        {/* pre-wrap keeps the line breaks typed with Shift+Enter, and
            break-word stops a long link from stretching the bubble. */}
        <Text
          size="sm"
          style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
        >
          {content}
        </Text>
      </Paper>
      {footer}
    </Stack>
  );
}
