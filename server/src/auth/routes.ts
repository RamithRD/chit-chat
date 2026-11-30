import { Router, type Response } from 'express';
import {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  SESSION_COOKIE_NAME,
  USERNAME_PATTERN,
  type Credentials,
  type HttpError,
  type HttpErrorCode,
  type User,
  type UserResponse,
} from '@chitchat/shared';
import { pool } from '../db/pool.js';
import {
  clearSessionCookie,
  parseCookies,
  setSessionCookie,
} from './cookies.js';
import { requireAuth, type AuthLocals } from './middleware.js';
import { hashPassword, verifyPassword } from './passwords.js';
import { closeSocketsForSession } from '../realtime/gateway.js';
import { createSession, deleteSession, hashToken } from './sessions.js';

const UNIQUE_VIOLATION = '23505';

// Login for an unknown username verifies against this instead of returning
// early, so the response takes as long as it does for a real account.
const dummyHash = hashPassword('not a real password');

function fail(
  res: Response,
  status: number,
  code: HttpErrorCode,
  detail: string,
) {
  const body: HttpError = { code, detail };
  res.status(status).json(body);
}

function readCredentials(body: unknown): Credentials | null {
  if (typeof body !== 'object' || body === null) return null;
  const { username, password } = body as Record<string, unknown>;
  if (typeof username !== 'string' || typeof password !== 'string') return null;
  return { username: username.trim().toLowerCase(), password };
}

async function startSession(res: Response, user: User, status: number) {
  setSessionCookie(res, await createSession(user.id));
  const body: UserResponse = { user };
  res.status(status).json(body);
}

export const authRouter = Router();

authRouter.post('/register', async (req, res) => {
  const credentials = readCredentials(req.body);
  if (!credentials) {
    fail(res, 400, 'invalid_input', 'username and password are required');
    return;
  }
  const { username, password } = credentials;
  if (!USERNAME_PATTERN.test(username)) {
    fail(
      res,
      400,
      'invalid_input',
      'username must be 3 to 20 lowercase letters, digits or underscores',
    );
    return;
  }
  if (
    password.length < MIN_PASSWORD_LENGTH ||
    password.length > MAX_PASSWORD_LENGTH
  ) {
    fail(
      res,
      400,
      'invalid_input',
      `password must be ${MIN_PASSWORD_LENGTH} to ${MAX_PASSWORD_LENGTH} characters`,
    );
    return;
  }

  let user: User;
  try {
    // Insert and let the unique constraint decide.
    const { rows } = await pool.query<User>(
      `insert into users (username, password_hash)
       values ($1, $2)
       returning id::text as id, username`,
      [username, await hashPassword(password)],
    );
    user = rows[0]!;
  } catch (err) {
    if ((err as { code?: unknown }).code === UNIQUE_VIOLATION) {
      fail(res, 409, 'username_taken', 'That username is already registered');
      return;
    }
    throw err;
  }
  await startSession(res, user, 201);
});

authRouter.post('/login', async (req, res) => {
  const credentials = readCredentials(req.body);
  if (!credentials || credentials.password.length > MAX_PASSWORD_LENGTH) {
    fail(res, 400, 'invalid_input', 'username and password are required');
    return;
  }
  const { rows } = await pool.query<User & { password_hash: string }>(
    `select id::text as id, username, password_hash
       from users
      where username = $1`,
    [credentials.username],
  );
  const row = rows[0];
  const matches = await verifyPassword(
    credentials.password,
    row?.password_hash ?? (await dummyHash),
  );
  if (!row || !matches) {
    fail(res, 401, 'invalid_credentials', 'Wrong username or password');
    return;
  }
  await startSession(res, { id: row.id, username: row.username }, 200);
});

// No requireAuth: logging out with a missing or expired session should still clear the cookie and succeed
authRouter.post('/logout', async (req, res) => {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE_NAME];
  if (token) {
    await deleteSession(token);
    // A socket is only checked when it opens, so without this a signed-out
    // tab would keep receiving messages until it was closed.
    closeSocketsForSession(hashToken(token));
  }
  clearSessionCookie(res);
  res.status(204).end();
});

authRouter.get(
  '/me',
  requireAuth,
  (_req, res: Response<UserResponse, AuthLocals>) => {
    res.json({ user: res.locals.user });
  },
);
