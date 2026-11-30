// Decides when to tell the other person "typing" and "stopped typing".
// No React and no socket in here; the caller passes the function that sends.

// The receiving side clears its indicator after TYPING_TIMEOUT_MS (5s)
// without news, so a "still typing" every 3 seconds keeps it showing with
// room for a slow network.
export const TYPING_RESEND_MS = 3000;
export const TYPING_IDLE_MS = 3000;

export type TypingNotifier = {
  // The user changed the text and the box is not empty.
  keystroke: () => void;
  // The user sent the message, cleared the box or left the chat.
  stop: () => void;
};

export function createTypingNotifier(
  send: (isTyping: boolean) => void,
): TypingNotifier {
  // Whether the other side currently believes the user is typing.
  let announced = false;
  let lastAnnouncedAt = -Infinity;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;

  function keystroke(): void {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(stop, TYPING_IDLE_MS);

    // One event per few seconds is enough to keep the indicator up. One per
    // keystroke would be a frame for every letter.
    if (Date.now() - lastAnnouncedAt < TYPING_RESEND_MS) return;
    announced = true;
    lastAnnouncedAt = Date.now();
    send(true);
  }

  function stop(): void {
    clearTimeout(idleTimer);
    if (!announced) return;
    announced = false;
    send(false);
  }

  return { keystroke, stop };
}
