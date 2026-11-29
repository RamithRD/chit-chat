import type { ServerResponse } from 'node:http';
import { SESSION_COOKIE_NAME } from '@chitchat/shared';
import { config } from '../config.js';

export function parseCookies(
  header: string | undefined,
): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const part of header?.split(';') ?? []) {
    const eq = part.indexOf('=');
    if (eq < 1) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    // The first value wins, as the more specific path is sent first; a later
    // duplicate must not be able to override the session cookie.
    if (!name || name in cookies) continue;
    try {
      cookies[name] = decodeURIComponent(value);
    } catch {
      // A value that is not valid percent-encoding is kept as sent.
      cookies[name] = value;
    }
  }
  return cookies;
}

function sessionCookie(value: string, maxAgeSeconds: number): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${value}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (config.cookieSecure) parts.push('Secure');
  return parts.join('; ');
}

export function setSessionCookie(res: ServerResponse, token: string): void {
  res.appendHeader(
    'Set-Cookie',
    sessionCookie(token, config.sessionTtlSeconds),
  );
}

// Browsers only delete a cookie when the attributes match the ones it was
// set with, so this reuses the same builder with an immediate expiry.
export function clearSessionCookie(res: ServerResponse): void {
  res.appendHeader('Set-Cookie', sessionCookie('', 0));
}
