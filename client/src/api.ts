import type {
  Contact,
  Credentials,
  HistoryResponse,
  HttpError,
  HttpErrorCode,
  User,
  UserResponse,
  UsersResponse,
} from '@chitchat/shared';

export class ApiError extends Error {
  readonly code: HttpErrorCode;
  readonly detail: string;

  constructor({ code, detail }: HttpError) {
    super(detail);
    this.name = 'ApiError';
    this.code = code;
    this.detail = detail;
  }
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.ok) {
    return (res.status === 204 ? undefined : await res.json()) as T;
  }
  // A proxy or gateway in front of the server can answer with a non-JSON
  // page, for example while the server is restarting.
  const error: HttpError = await res.json().catch(() => ({
    code: 'internal_error',
    detail: 'The server is not responding. Please try again',
  }));
  throw new ApiError(error);
}

export async function register(credentials: Credentials): Promise<User> {
  const { user } = await request<UserResponse>(
    'POST',
    '/api/register',
    credentials,
  );
  return user;
}

export async function login(credentials: Credentials): Promise<User> {
  const { user } = await request<UserResponse>(
    'POST',
    '/api/login',
    credentials,
  );
  return user;
}

export function logout(): Promise<void> {
  return request<void>('POST', '/api/logout');
}

// Resolves to null when nobody is signed in: that is an expected answer on
// every first visit, so callers should not have to treat it as a failure.
export async function me(): Promise<User | null> {
  try {
    const { user } = await request<UserResponse>('GET', '/api/me');
    return user;
  } catch (err) {
    if (err instanceof ApiError && err.code === 'unauthenticated') return null;
    throw err;
  }
}

export async function listContacts(): Promise<Contact[]> {
  const { users } = await request<UsersResponse>('GET', '/api/users');
  return users;
}

// One page of the chat with one user: the most recent, or with
// `beforeMessageId` the page of older messages before that one.
export function fetchHistory(
  userId: string,
  beforeMessageId?: string,
): Promise<HistoryResponse> {
  const query =
    beforeMessageId === undefined ? '' : `?beforeMessageId=${beforeMessageId}`;
  return request<HistoryResponse>(
    'GET',
    `/api/conversations/${userId}/messages${query}`,
  );
}

export function isSignedOut(err: unknown): boolean {
  return err instanceof ApiError && err.code === 'unauthenticated';
}

export function errorMessage(err: unknown): string {
  return err instanceof ApiError
    ? err.detail
    : 'Could not reach the server. Check your connection and try again';
}
