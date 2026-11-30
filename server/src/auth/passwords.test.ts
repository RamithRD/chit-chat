import { expect, test } from 'vitest';
import { hashPassword, verifyPassword } from './passwords.js';

test('a hashed password verifies', async () => {
  const hash = await hashPassword('correct horse');
  expect(await verifyPassword('correct horse', hash)).toBe(true);
});

test('a wrong password does not verify', async () => {
  const hash = await hashPassword('correct horse');
  expect(await verifyPassword('wrong horse', hash)).toBe(false);
});

test('two hashes of the same password differ', async () => {
  expect(await hashPassword('correct horse')).not.toBe(
    await hashPassword('correct horse'),
  );
});

test('a malformed stored hash does not verify', async () => {
  expect(await verifyPassword('correct horse', 'not-a-hash')).toBe(false);
  expect(await verifyPassword('correct horse', 'scrypt$0$0$0$AA==$AA==')).toBe(
    false,
  );
});
