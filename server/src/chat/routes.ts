// The HTTP side of chatting: who there is to talk to, and the history of
// one chat. Live events go over the WebSocket instead.

import { Router, type Response } from 'express';
import {
  HISTORY_DEFAULT_LIMIT,
  HISTORY_MAX_LIMIT,
  type Contact,
  type HistoryResponse,
  type UsersResponse,
} from '@chitchat/shared';
import { requireAuth, type AuthLocals } from '../auth/middleware.js';
import { pool } from '../db/pool.js';
import { fail } from '../httpErrors.js';
import { conversationHistory } from '../realtime/messageService.js';
import { isOnline } from '../realtime/registry.js';

const MAX_BIGINT = 9223372036854775807n;

// Ids arrive as text in the URL. Anything that is not a number the id column
// could hold is refused here, so it never reaches Postgres as a cast error.
function isId(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{1,19}$/.test(value)) return false;
  return BigInt(value) <= MAX_BIGINT;
}

// Returns null for a limit that makes no sense. A limit above the cap is not
// an error: the caller simply gets the most the server will give.
function readLimit(value: unknown): number | null {
  if (value === undefined) return HISTORY_DEFAULT_LIMIT;
  if (typeof value !== 'string' || !/^\d{1,9}$/.test(value)) return null;
  const limit = Number(value);
  if (limit < 1) return null;
  return Math.min(limit, HISTORY_MAX_LIMIT);
}

async function userExists(userId: string): Promise<boolean> {
  const { rows } = await pool.query('select 1 from users where id = $1', [
    userId,
  ]);
  return rows.length > 0;
}

type ContactRow = { id: string; username: string; unread_count: number };

export const chatRouter = Router();

chatRouter.get(
  '/users',
  requireAuth,
  async (_req, res: Response<UsersResponse, AuthLocals>) => {
    const me = res.locals.user.id;
    // One query for everyone and their unread counts. The join only matches
    // unread messages sent to the caller, and the left join keeps the people
    // who have none, with a count of zero.
    const { rows } = await pool.query<ContactRow>(
      `select u.id::text as id,
              u.username,
              count(m.id)::int as unread_count
         from users u
         left join messages m
           on m.sender_id = u.id
          and m.recipient_id = $1
          and m.read_at is null
        where u.id <> $1
        group by u.id
        order by u.username`,
      [me],
    );
    // Who is online lives in this process's memory, not in the database.
    const users: Contact[] = rows.map((row) => ({
      id: row.id,
      username: row.username,
      isOnline: isOnline(row.id),
      unreadCount: row.unread_count,
    }));
    res.json({ users });
  },
);

chatRouter.get(
  '/conversations/:userId/messages',
  requireAuth,
  async (req, res: Response<HistoryResponse, AuthLocals>) => {
    const me = res.locals.user.id;
    const { userId } = req.params;
    // requireAuth leaves the query string untyped. Its values are whatever
    // the caller sent (text, a list, or nothing), so each is checked below.
    const query = req.query as Record<string, unknown>;
    const { beforeMessageId } = query;

    if (!isId(userId)) {
      fail(res, 400, 'invalid_input', 'userId is not a valid id');
      return;
    }
    if (userId === me) {
      fail(res, 400, 'invalid_input', 'There is no chat with yourself');
      return;
    }
    const limit = readLimit(query.limit);
    if (limit === null) {
      fail(res, 400, 'invalid_input', 'limit must be a whole number above 0');
      return;
    }
    if (beforeMessageId !== undefined && !isId(beforeMessageId)) {
      fail(res, 400, 'invalid_input', 'beforeMessageId is not a valid id');
      return;
    }

    // Checked separately from the history query, which cannot tell "no such
    // user" from "no messages yet": both come back as an empty list.
    if (!(await userExists(userId))) {
      fail(res, 404, 'not_found', 'That user does not exist');
      return;
    }

    res.json(await conversationHistory(me, userId, limit, beforeMessageId));
  },
);
