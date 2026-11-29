import { Burger, Button, Group, Text, Title } from '@mantine/core';

type Props = {
  username: string;
  navOpen: boolean;
  onToggleNav: () => void;
  loggingOut: boolean;
  onLogout: () => void;
};

export function AppHeader({
  username,
  navOpen,
  onToggleNav,
  loggingOut,
  onLogout,
}: Props) {
  return (
    <Group h="100%" px="md" justify="space-between" wrap="nowrap">
      <Group gap="sm" wrap="nowrap">
        <Burger
          opened={navOpen}
          onClick={onToggleNav}
          hiddenFrom="sm"
          size="sm"
          aria-label={navOpen ? 'Hide people' : 'Show people'}
        />
        <Title order={1} size="h4">
          ChitChat
        </Title>
      </Group>

      <Group gap="sm" wrap="nowrap" miw={0}>
        <Text size="sm" c="dimmed" truncate>
          {username}
        </Text>
        <Button
          variant="default"
          size="xs"
          loading={loggingOut}
          disabled={loggingOut}
          onClick={onLogout}
        >
          Log out
        </Button>
      </Group>
    </Group>
  );
}
