import { Box } from '@mantine/core';

type Props = { isOnline: boolean };

export function PresenceDot({ isOnline }: Props) {
  return (
    <Box
      // The colour alone says nothing to a screen reader.
      role="img"
      aria-label={isOnline ? 'Online' : 'Offline'}
      w={8}
      h={8}
      bdrs="50%"
      bg={isOnline ? 'vscode.6' : 'dark.3'}
      // Stops a long name beside it from squeezing the dot into an oval.
      flex="none"
    />
  );
}
