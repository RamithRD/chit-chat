import { Text } from '@mantine/core';
import type { ConnectionStatus } from '../socket';

type Props = { status: ConnectionStatus };

export function ConnectionBanner({ status }: Props) {
  if (status !== 'offline') return null;
  return (
    <Text role="status" size="xs" ta="center" py={4} bg="dark.5" c="dark.0">
      Reconnecting…
    </Text>
  );
}
