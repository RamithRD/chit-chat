import { MAX_CONTENT_LENGTH } from '@chitchat/shared';
import { describe, expect, test } from 'vitest';
import { parseClientEvent } from './parseClientEvent.js';

const UUID = '3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b';

const parse = (frame: unknown) => parseClientEvent(JSON.stringify(frame));

function expectError(frame: unknown, code: string) {
  const result = parse(frame);
  expect(result).toMatchObject({ ok: false, code });
  expect(result).toHaveProperty('detail', expect.any(String));
  return result;
}

describe('frames that are not an event at all', () => {
  test('invalid JSON is invalid_json', () => {
    expect(parseClientEvent('{not json')).toMatchObject({
      ok: false,
      code: 'invalid_json',
    });
    expect(parseClientEvent('')).toMatchObject({ code: 'invalid_json' });
  });

  test('valid JSON that is not an object is invalid_payload', () => {
    expectError('message.send', 'invalid_payload');
    expectError(null, 'invalid_payload');
    expectError(42, 'invalid_payload');
    expectError([], 'invalid_payload');
    expectError([{ type: 'sync', afterMessageId: '0' }], 'invalid_payload');
  });

  test('a missing or non-string type is unknown_type', () => {
    expectError({}, 'unknown_type');
    expectError({ afterMessageId: '0' }, 'unknown_type');
    expectError({ type: 7 }, 'unknown_type');
    expectError({ type: null }, 'unknown_type');
    expectError({ type: ['sync'] }, 'unknown_type');
  });

  test('a type that is not in the spec is unknown_type', () => {
    expectError({ type: 'message.delete' }, 'unknown_type');
    expectError({ type: 'MESSAGE.SEND' }, 'unknown_type');
    // Server-to-client names are not accepted from a client.
    expectError({ type: 'message.ack' }, 'unknown_type');
  });
});

describe('message.send', () => {
  const valid = {
    type: 'message.send',
    clientMessageId: UUID,
    recipientId: '22',
    content: 'hello',
  };

  test('a valid event is returned', () => {
    expect(parse(valid)).toEqual({ ok: true, event: valid });
  });

  test('extra fields are dropped', () => {
    const result = parse({ ...valid, senderId: '1', createdAt: 'yesterday' });
    expect(result).toEqual({ ok: true, event: valid });
  });

  test('content is trimmed', () => {
    const result = parse({ ...valid, content: '  hello there \n' });
    expect(result).toEqual({
      ok: true,
      event: { ...valid, content: 'hello there' },
    });
  });

  test('a missing or non-UUID clientMessageId is invalid_payload', () => {
    for (const clientMessageId of [undefined, 'abc', 123, UUID + '0']) {
      const result = expectError(
        { ...valid, clientMessageId },
        'invalid_payload',
      );
      // It was not readable, so there is nothing to echo back.
      expect(result).toHaveProperty('clientMessageId', undefined);
    }
  });

  test('a missing or wrongly typed recipientId is invalid_payload', () => {
    for (const recipientId of [undefined, 22, 'abc', '-1', '2.5', '']) {
      const result = expectError({ ...valid, recipientId }, 'invalid_payload');
      expect(result).toHaveProperty('clientMessageId', UUID);
    }
  });

  test('a missing or non-string content is invalid_payload', () => {
    for (const content of [undefined, 5, null, ['hello']]) {
      const result = expectError({ ...valid, content }, 'invalid_payload');
      expect(result).toHaveProperty('clientMessageId', UUID);
    }
  });

  test('empty and whitespace-only content is invalid_content', () => {
    for (const content of ['', '   ', '\n\t ']) {
      const result = expectError({ ...valid, content }, 'invalid_content');
      expect(result).toHaveProperty('clientMessageId', UUID);
    }
  });

  test('content at the limit is accepted', () => {
    const content = 'a'.repeat(MAX_CONTENT_LENGTH);
    expect(parse({ ...valid, content })).toEqual({
      ok: true,
      event: { ...valid, content },
    });
  });

  test('content over the limit is invalid_content', () => {
    const content = 'a'.repeat(MAX_CONTENT_LENGTH + 1);
    const result = expectError({ ...valid, content }, 'invalid_content');
    expect(result).toHaveProperty('clientMessageId', UUID);
  });

  test('the limit applies after trimming', () => {
    const content = ` ${'a'.repeat(MAX_CONTENT_LENGTH)} `;
    expect(parse({ ...valid, content })).toMatchObject({ ok: true });
  });
});

// message.delivered and message.read have the same fields, so the same
// checks run against both.
describe.each(['message.delivered', 'message.read'])('%s', (type) => {
  const valid = { type, senderId: '11', upToMessageId: '1001' };

  test('a valid event is returned', () => {
    expect(parse(valid)).toEqual({ ok: true, event: valid });
  });

  test('extra fields are dropped', () => {
    const result = parse({ ...valid, recipientId: '22', readAt: 'now' });
    expect(result).toEqual({ ok: true, event: valid });
  });

  test('a missing or wrongly typed senderId is invalid_payload', () => {
    for (const senderId of [undefined, 11, 'eleven', null]) {
      expectError({ ...valid, senderId }, 'invalid_payload');
    }
  });

  test('a missing or wrongly typed upToMessageId is invalid_payload', () => {
    for (const upToMessageId of [undefined, 1001, '10.5', '']) {
      expectError({ ...valid, upToMessageId }, 'invalid_payload');
    }
  });

  test('errors carry no clientMessageId, even if one was sent', () => {
    const result = expectError(
      { type, clientMessageId: UUID },
      'invalid_payload',
    );
    expect(result).toHaveProperty('clientMessageId', undefined);
  });
});

describe('typing', () => {
  const valid = { type: 'typing', recipientId: '22', isTyping: true };

  test('a valid event is returned, for both true and false', () => {
    expect(parse(valid)).toEqual({ ok: true, event: valid });
    const stopped = { ...valid, isTyping: false };
    expect(parse(stopped)).toEqual({ ok: true, event: stopped });
  });

  test('extra fields are dropped', () => {
    const result = parse({ ...valid, senderId: '1' });
    expect(result).toEqual({ ok: true, event: valid });
  });

  test('a missing or wrongly typed recipientId is invalid_payload', () => {
    for (const recipientId of [undefined, 22, 'abc']) {
      expectError({ ...valid, recipientId }, 'invalid_payload');
    }
  });

  test('a missing or non-boolean isTyping is invalid_payload', () => {
    for (const isTyping of [undefined, 'true', 'false', 0, 1, null]) {
      expectError({ ...valid, isTyping }, 'invalid_payload');
    }
  });
});

describe('sync', () => {
  const valid = { type: 'sync', afterMessageId: '1001' };

  test('a valid event is returned', () => {
    expect(parse(valid)).toEqual({ ok: true, event: valid });
  });

  test('"0" is valid, for a tab with no messages yet', () => {
    const first = { type: 'sync', afterMessageId: '0' };
    expect(parse(first)).toEqual({ ok: true, event: first });
  });

  test('extra fields are dropped', () => {
    const result = parse({ ...valid, limit: 5000 });
    expect(result).toEqual({ ok: true, event: valid });
  });

  test('a missing or wrongly typed afterMessageId is invalid_payload', () => {
    for (const afterMessageId of [undefined, 0, 1001, null, '', '-1', 'x']) {
      expectError({ ...valid, afterMessageId }, 'invalid_payload');
    }
  });
});
