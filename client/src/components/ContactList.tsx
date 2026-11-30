import type { Contact } from '@chitchat/shared';
import { Alert, Badge, Button, NavLink, Stack } from '@mantine/core';
import { EmptyState } from './EmptyState';
import { PresenceDot } from './PresenceDot';

type Props = {
  contacts: Contact[];
  openChatId: string | null;
  error?: string;
  onRetry: () => void;
  onSelect: (contactId: string) => void;
};

export function ContactList({
  contacts,
  openChatId,
  error,
  onRetry,
  onSelect,
}: Props) {
  if (error) {
    return (
      <Alert color="red" title="Could not load people" m="md">
        <Stack gap="xs" align="flex-start">
          {error}
          <Button size="xs" variant="default" onClick={onRetry}>
            Try again
          </Button>
        </Stack>
      </Alert>
    );
  }

  if (contacts.length === 0) {
    return (
      <EmptyState
        title="No one else is here yet"
        hint="People appear in this list as soon as they sign up."
      />
    );
  }

  return (
    <Stack gap={0} component="nav" aria-label="People">
      {contacts.map((contact) => (
        <NavLink
          key={contact.id}
          label={contact.username}
          active={contact.id === openChatId}
          leftSection={<PresenceDot isOnline={contact.isOnline} />}
          onClick={() => onSelect(contact.id)}
          rightSection={
            contact.unreadCount > 0 && (
              <Badge
                size="sm"
                circle
                aria-label={`${contact.unreadCount} unread`}
              >
                {contact.unreadCount}
              </Badge>
            )
          }
        />
      ))}
    </Stack>
  );
}
