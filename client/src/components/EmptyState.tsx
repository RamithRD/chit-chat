import { Stack, Text } from '@mantine/core';

type Props = { title: string; hint: string };

// What a part of the screen shows while it has nothing to show yet.
export function EmptyState({ title, hint }: Props) {
  return (
    <Stack gap={4} align="center" justify="center" flex={1} p="md">
      <Text fw={500}>{title}</Text>
      <Text size="sm" c="dimmed" ta="center">
        {hint}
      </Text>
    </Stack>
  );
}
