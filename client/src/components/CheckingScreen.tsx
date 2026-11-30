import { Center, Loader } from '@mantine/core';

export function CheckingScreen() {
  return (
    <Center mih="100dvh">
      <Loader aria-label="Checking your session" />
    </Center>
  );
}
