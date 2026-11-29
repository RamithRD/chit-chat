import { expect, test } from 'vitest';
import { parseCookies } from './cookies.js';

test('parses several cookies', () => {
  expect(parseCookies('sid=abc; theme=dark')).toEqual({
    sid: 'abc',
    theme: 'dark',
  });
});

test('returns nothing for a missing or empty header', () => {
  expect(parseCookies(undefined)).toEqual({});
  expect(parseCookies('')).toEqual({});
});

test('keeps "=" inside a value and decodes percent-encoding', () => {
  expect(parseCookies('a=b=c; d=x%20y')).toEqual({ a: 'b=c', d: 'x y' });
});

test('the first of two cookies with the same name wins', () => {
  expect(parseCookies('sid=first; sid=second')).toEqual({ sid: 'first' });
});

test('skips malformed pairs and survives bad encoding', () => {
  expect(parseCookies('novalue; =x; bad=%E0%A4%A')).toEqual({
    bad: '%E0%A4%A',
  });
});
