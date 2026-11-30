import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createTypingNotifier, type TypingNotifier } from './typingNotifier';

let sent: boolean[];
let typing: TypingNotifier;

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  typing = createTypingNotifier((isTyping) => sent.push(isTyping));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('typing notifier', () => {
  test('the first keystroke says typing, once', () => {
    typing.keystroke();
    typing.keystroke();
    typing.keystroke();
    expect(sent).toEqual([true]);
  });

  test('steady typing repeats it at most once every 3 seconds', () => {
    // A key every half second for nine and a half seconds.
    for (let i = 0; i < 20; i++) {
      typing.keystroke();
      vi.advanceTimersByTime(500);
    }
    expect(sent).toEqual([true, true, true, true]);
  });

  test('three seconds without a key says stopped', () => {
    typing.keystroke();
    vi.advanceTimersByTime(2999);
    expect(sent).toEqual([true]);
    vi.advanceTimersByTime(1);
    expect(sent).toEqual([true, false]);
  });

  test('stop says stopped straight away, and only once', () => {
    typing.keystroke();
    typing.stop();
    typing.stop();
    vi.advanceTimersByTime(10_000);
    expect(sent).toEqual([true, false]);
  });

  test('stop without typing says nothing', () => {
    typing.stop();
    expect(sent).toEqual([]);
  });

  test('typing again after a pause says typing again', () => {
    typing.keystroke();
    vi.advanceTimersByTime(3000);
    typing.keystroke();
    expect(sent).toEqual([true, false, true]);
  });

  test('typing again right after a stop still waits out the 3 seconds', () => {
    typing.keystroke();
    vi.advanceTimersByTime(1000);
    typing.stop();
    typing.keystroke();
    expect(sent).toEqual([true, false]);
    vi.advanceTimersByTime(2000);
    typing.keystroke();
    expect(sent).toEqual([true, false, true]);
  });
});
