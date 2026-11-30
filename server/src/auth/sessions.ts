import { createHash, randomBytes } from 'node:crypto';
import type { User } from '@chitchat/shared';
import { config } from '../config.js';
import { pool } from '../db/pool.js';

// Only the hash is stored, so a leaked sessions table cannot be replayed as
// cookies. Plain SHA-256 is enough because the token is 256 random bits, not
// a guessable password. Exported so other modules can refer to a session by
// this hash instead of holding on to the raw token.
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export async function createSession(userId: string): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await pool.query(
    `insert into sessions (token_hash, user_id, expires_at)
     values ($1, $2, now() + make_interval(secs => $3))`,
    [hashToken(token), userId, config.sessionTtlSeconds],
  );
  return token;
}

export async function getSessionUser(token: string): Promise<User | null> {
  const { rows } = await pool.query<User>(
    `select u.id::text as id, u.username
       from sessions s
       join users u on u.id = s.user_id
      where s.token_hash = $1 and s.expires_at > now()`,
    [hashToken(token)],
  );
  return rows[0] ?? null;
}

export async function deleteSession(token: string): Promise<void> {
  await pool.query('delete from sessions where token_hash = $1', [
    hashToken(token),
  ]);
}
