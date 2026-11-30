import { Code, Text } from '@mantine/core';
import type { DemoLogin } from '../api';

type Props = { demoLogin: DemoLogin };

// Only rendered when the server says it created the demo accounts.
export function DemoHint({ demoLogin }: Props) {
  return (
    <Text size="sm" c="dimmed" ta="center">
      Demo accounts:{' '}
      {demoLogin.usernames.map((username, index) => (
        <span key={username}>
          {index > 0 && ' and '}
          <Code>{username}</Code>
        </span>
      ))}
      {'. Password: '}
      <Code>{demoLogin.password}</Code>
    </Text>
  );
}
