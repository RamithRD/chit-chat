import type { RequestHandler } from 'express';
import {
  SESSION_COOKIE_NAME,
  type HttpError,
  type User,
} from '@chitchat/shared';
import { parseCookies } from './cookies.js';
import { getSessionUser } from './sessions.js';

export type AuthLocals = { user: User };

export const requireAuth: RequestHandler<
  Record<string, string>,
  unknown,
  unknown,
  unknown,
  AuthLocals
> = async (req, res, next) => {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE_NAME];
  const user = token ? await getSessionUser(token) : null;
  if (!user) {
    const body: HttpError = {
      code: 'unauthenticated',
      detail: 'No valid session',
    };
    res.status(401).json(body);
    return;
  }
  res.locals.user = user;
  next();
};
