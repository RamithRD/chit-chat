import type { Response } from 'express';
import type { HttpError, HttpErrorCode } from '@chitchat/shared';

// Every route answers an error with this one shape, so the client has a
// single thing to parse.
export function fail(
  res: Response,
  status: number,
  code: HttpErrorCode,
  detail: string,
): void {
  const body: HttpError = { code, detail };
  res.status(status).json(body);
}
