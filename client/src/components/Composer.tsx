import { MAX_CONTENT_LENGTH } from '@chitchat/shared';
import { Button, Group, Stack, Text, Textarea } from '@mantine/core';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createTypingNotifier, type TypingNotifier } from '../typingNotifier';

// The counter only appears when it becomes useful.
const SHOW_COUNTER_FROM = MAX_CONTENT_LENGTH - 200;

type Props = {
  contactName: string;
  onSend: (text: string) => void;
  onTyping: (isTyping: boolean) => void;
};

export function Composer({ contactName, onSend, onTyping }: Props) {
  const [text, setText] = useState('');

  // The notifier lives as long as this composer, which is as long as the
  // chat is open. It reads onTyping through a ref because the parent passes
  // a new function on every render.
  const onTypingRef = useRef(onTyping);
  useEffect(() => {
    onTypingRef.current = onTyping;
  });
  const typing = useRef<TypingNotifier | null>(null);
  useEffect(() => {
    const notifier = createTypingNotifier((isTyping) =>
      onTypingRef.current(isTyping),
    );
    typing.current = notifier;
    // Leaving the chat ends "typing…" on the other side straight away.
    return () => notifier.stop();
  }, []);

  function handleChange(value: string) {
    setText(value);
    if (value.trim() === '') typing.current?.stop();
    else typing.current?.keystroke();
  }

  // Measured the way the server measures it: after trimming.
  const length = text.trim().length;
  const tooLong = length > MAX_CONTENT_LENGTH;
  const canSend = length > 0 && !tooLong;

  function submit() {
    if (!canSend) return;
    onSend(text);
    setText('');
    typing.current?.stop();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || event.shiftKey) return;
    // Enter also confirms a word in Japanese, Chinese and Korean input.
    // That keystroke belongs to the keyboard, not to the chat.
    if (event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  }

  return (
    <Stack gap={4} p="md">
      <Group align="flex-end" gap="sm" wrap="nowrap">
        <Textarea
          flex={1}
          aria-label={`Message to ${contactName}`}
          placeholder="Write a message"
          autosize
          minRows={1}
          maxRows={6}
          value={text}
          onChange={(event) => handleChange(event.currentTarget.value)}
          onKeyDown={handleKeyDown}
          error={tooLong}
        />
        <Button onClick={submit} disabled={!canSend}>
          Send
        </Button>
      </Group>
      {length >= SHOW_COUNTER_FROM && (
        <Text size="xs" ta="right" c={tooLong ? 'red.5' : 'dimmed'}>
          {length} / {MAX_CONTENT_LENGTH}
        </Text>
      )}
    </Stack>
  );
}
