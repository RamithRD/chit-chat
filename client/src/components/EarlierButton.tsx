import { Button, Stack, Text } from '@mantine/core';
import { useState } from 'react';
import { errorMessage } from '../api';

type Props = { onLoad: () => Promise<void> };

export function EarlierButton({ onLoad }: Props) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();

  async function handleClick() {
    setLoading(true);
    setError(undefined);
    try {
      await onLoad();
    } catch (err) {
      setError(errorMessage(err));
    }
    setLoading(false);
  }

  return (
    <Stack gap={4} align="center">
      <Button
        size="compact-sm"
        variant="default"
        loading={loading}
        onClick={handleClick}
      >
        Load earlier messages
      </Button>
      {error && (
        <Text size="xs" c="red.5" role="alert">
          {error}
        </Text>
      )}
    </Stack>
  );
}
