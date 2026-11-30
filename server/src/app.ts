import { fileURLToPath } from 'node:url';
import express, {
  type ErrorRequestHandler,
  type RequestHandler,
} from 'express';
import type { HttpError } from '@chitchat/shared';
import { DEMO_PASSWORD, DEMO_USERNAMES } from './auth/demoUsers.js';
import { authRouter } from './auth/routes.js';
import { chatRouter } from './chat/routes.js';
import { config } from './config.js';
import { pool } from './db/pool.js';

// express.json rejects malformed or oversized bodies by passing an error
// tagged with an `entity.*` type. Without this handler those would leave as
// Express's HTML error page instead of the spec's { code, detail } shape.
const bodyErrors: ErrorRequestHandler = (err, _req, res, next) => {
  const type = (err as { type?: unknown }).type;
  if (typeof type !== 'string' || !type.startsWith('entity.')) {
    next(err);
    return;
  }
  const body: HttpError = {
    code: 'invalid_input',
    detail: 'Request body must be valid JSON under 10kb',
  };
  res.status(400).json(body);
};

// Sits before the static client so a mistyped API path gets the spec's JSON
// 404 instead of an HTML page that an API caller would fail to parse.
const apiNotFound: RequestHandler = (_req, res) => {
  const body: HttpError = { code: 'not_found', detail: 'No such route' };
  res.status(404).json(body);
};

// Last resort for anything a route did not handle. The real error goes to the
// log only: its message can carry SQL, file paths or other internals.
const internalErrors: ErrorRequestHandler = (err, req, res, next) => {
  console.error(`${req.method} ${req.path} failed`, err);
  // Once part of a response is on the wire a JSON body can no longer be sent;
  // Express's default handler closes the connection instead.
  if (res.headersSent) {
    next(err);
    return;
  }
  const body: HttpError = {
    code: 'internal_error',
    detail: 'Something went wrong. Please try again',
  };
  res.status(500).json(body);
};

export function createApp() {
  const app = express();
  // Naming the framework only helps someone pick exploits to try.
  app.disable('x-powered-by');

  app.get('/health', async (_req, res) => {
    try {
      await pool.query('SELECT 1');
      // The login screen needs to know about the demo accounts before
      // anyone is signed in, and this is the one reply that is public. The
      // field is left out entirely when seeding is off.
      const demoLogin = config.seedDemoUsers
        ? { usernames: DEMO_USERNAMES, password: DEMO_PASSWORD }
        : undefined;
      res.json({ status: 'ok', db: 'up', demoLogin });
    } catch {
      res.status(503).json({ status: 'error', db: 'down' });
    }
  });

  app.use(
    '/api',
    express.json({ limit: '10kb' }),
    authRouter,
    chatRouter,
    apiNotFound,
    bodyErrors,
  );

  app.use(
    express.static(
      fileURLToPath(new URL('../../client/dist', import.meta.url)),
    ),
  );

  app.use(internalErrors);

  return app;
}
