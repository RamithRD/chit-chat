import { expect, test } from 'vitest';
import { config } from './config.js';

test('config has a numeric port', () => {
  expect(config.port).toBeTypeOf('number');
});
