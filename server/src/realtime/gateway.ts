// The WebSocket transport layer: who may connect, who is online and
// getting frames in and events out. It knows nothing about messages,
// that logic lives in the handlers

import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  HEARTBEAT_INTERVAL_MS,
  MAX_FRAME_BYTES,
  SESSION_COOKIE_NAME,
  type ClientEvent,
  type ServerEvent,
  type User,
} from '@chitchat/shared';
import { parseCookies } from '../auth/cookies.js';
import { getSessionUser, hashToken } from '../auth/sessions.js';
import { parseClientEvent } from './parseClientEvent.js';
import {
  addSocket,
  onlineUserIds,
  removeSocket,
  socketsOf,
} from './registry.js';

// noServer: this file decides who gets a socket, so ws must not accept
// connections on its own. maxPayload closes any frame over the limit.
const wss = new WebSocketServer({
  noServer: true,
  maxPayload: MAX_FRAME_BYTES,
});

// The handshake has not happened yet, so the reply is plain HTTP written
// straight onto the network socket.
function reject(socket: Duplex, status: number, reason: string): void {
  socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}

// Browsers attach cookies to WebSocket requests from any site, so without
// this check another website could open a socket as the signed-in user.
function isAllowedOrigin(request: IncomingMessage): boolean {
  const { origin, host } = request.headers;
  // Every browser sends Origin on a WebSocket request, so a request without
  // one is not from a page we serve.
  if (!origin || !host) return false;
  try {
    // The page's origin must be the host this request was sent to. An
    // attacker's page cannot fake either header, as the browser sets both.
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

async function handleUpgrade(
  request: IncomingMessage,
  socket: Duplex,
  head: Buffer,
) {
  // A network error while we wait on the database would otherwise crash
  // the process, because an unhandled 'error' event throws.
  const onSocketError = () => socket.destroy();
  socket.on('error', onSocketError);

  try {
    const { pathname } = new URL(request.url ?? '/', 'http://localhost');
    if (pathname !== '/ws') return reject(socket, 404, 'Not Found');

    if (!isAllowedOrigin(request)) return reject(socket, 403, 'Forbidden');

    const token = parseCookies(request.headers.cookie)[SESSION_COOKIE_NAME];
    const user = token ? await getSessionUser(token) : null;
    if (!token || !user) return reject(socket, 401, 'Unauthorized');
    const sessionHash = hashToken(token);

    socket.off('error', onSocketError);
    if (socket.destroyed) return;
    wss.handleUpgrade(request, socket, head, (ws) =>
      onConnection(ws, user, sessionHash),
    );
  } catch (err) {
    console.error('WebSocket upgrade failed', err);
    reject(socket, 500, 'Internal Server Error');
  }
}

function send(ws: WebSocket, event: ServerEvent): void {
  // A socket can close between the decision to send and the send itself.
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(event));
}

function announcePresence(userId: string, isOnline: boolean): void {
  for (const otherId of onlineUserIds()) {
    // The user's own tabs already know whether they are connected.
    if (otherId === userId) continue;
    for (const ws of socketsOf(otherId)) {
      send(ws, { type: 'presence', userId, isOnline });
    }
  }
}

// A user who just connected has missed every earlier "came online" event,
// so they are told who is already here.
function sendOnlineSnapshot(ws: WebSocket, userId: string): void {
  for (const otherId of onlineUserIds()) {
    if (otherId === userId) continue;
    send(ws, { type: 'presence', userId: otherId, isOnline: true });
  }
}

// Which sockets were opened with which session, so that logging out can
// close them. Keyed by the token's hash: the raw token is a credential and
// should not sit in memory for the life of a connection.
const socketsBySession = new Map<string, Set<WebSocket>>();

function rememberSession(sessionHash: string, ws: WebSocket): void {
  let sockets = socketsBySession.get(sessionHash);
  if (sockets === undefined) {
    sockets = new Set();
    socketsBySession.set(sessionHash, sockets);
  }
  sockets.add(ws);
}

function forgetSession(sessionHash: string, ws: WebSocket): void {
  const sockets = socketsBySession.get(sessionHash);
  if (sockets === undefined) return;
  sockets.delete(ws);
  // Drop empty entries, or the map would grow by one for every session ever
  // used to connect.
  if (sockets.size === 0) socketsBySession.delete(sessionHash);
}

// 4001 is in the range the WebSocket spec leaves to applications. The client
// reads it as "do not reconnect", unlike 1001 on a restart.
export function closeSocketsForSession(sessionHash: string): void {
  for (const ws of socketsBySession.get(sessionHash) ?? []) {
    ws.close(4001, 'Signed out');
  }
}

// The message, delivery, typing and sync handlers are not written yet. Valid
// events are accepted and dropped here until they are.
async function handleEvent(event: ClientEvent): Promise<void> {
  switch (event.type) {
    case 'message.send':
    case 'message.delivered':
    case 'message.read':
    case 'typing':
    case 'sync':
      return;
  }
}

async function onFrame(ws: WebSocket, user: User, raw: string): Promise<void> {
  const parsed = parseClientEvent(raw);
  if (!parsed.ok) {
    send(ws, {
      type: 'error',
      code: parsed.code,
      detail: parsed.detail,
      clientMessageId: parsed.clientMessageId,
    });
    return;
  }

  try {
    await handleEvent(parsed.event);
  } catch (err) {
    console.error(`${parsed.event.type} from user ${user.id} failed`, err);
    send(ws, {
      type: 'error',
      code: 'internal_error',
      detail: 'Something went wrong. Please try again',
      // Lets the client mark the exact message as failed and offer a retry.
      clientMessageId:
        parsed.event.type === 'message.send'
          ? parsed.event.clientMessageId
          : undefined,
    });
  }
}

// Sockets that were pinged and have not answered yet.
const awaitingPong = new Set<WebSocket>();

// A connection can die without a close frame (laptop lid, lost wifi). Without
// this check its user would stay "online" in the registry indefinitely.
function checkHeartbeats(): void {
  for (const ws of wss.clients) {
    if (awaitingPong.has(ws)) {
      // terminate, not close: a dead peer will never answer a close frame.
      ws.terminate();
      continue;
    }
    awaitingPong.add(ws);
    ws.ping();
  }
}

function onConnection(ws: WebSocket, user: User, sessionHash: string): void {
  rememberSession(sessionHash, ws);
  const { cameOnline } = addSocket(user.id, ws);
  if (cameOnline) announcePresence(user.id, true);
  sendOnlineSnapshot(ws, user.id);

  ws.on('pong', () => awaitingPong.delete(ws));

  // Frames from one socket are handled one at a time, in arrival order.
  // Each handler waits on the database, so without this two quick sends
  // could be saved, and therefore ordered, the wrong way round.
  let queue: Promise<void> = Promise.resolve();
  ws.on('message', (data) => {
    const raw = data.toString();
    queue = queue
      .then(() => onFrame(ws, user, raw))
      .catch((err) => console.error(`frame from user ${user.id} failed`, err));
  });

  // ws reports an oversized frame or a network failure as an 'error' event
  // and then closes the socket itself. With no listener Node would throw.
  ws.on('error', (err) => {
    console.error(`socket error for user ${user.id}:`, err.message);
  });

  ws.on('close', () => {
    awaitingPong.delete(ws);
    forgetSession(sessionHash, ws);
    const { wentOffline } = removeSocket(user.id, ws);
    if (wentOffline) announcePresence(user.id, false);
  });
}

let heartbeat: NodeJS.Timeout | undefined;

export function attachGateway(server: Server): void {
  server.on('upgrade', (request, socket, head) => {
    void handleUpgrade(request, socket, head);
  });
  heartbeat = setInterval(checkHeartbeats, HEARTBEAT_INTERVAL_MS);
  // The timer alone should not keep the process alive.
  heartbeat.unref();
}

// An open WebSocket counts as an open connection, so the HTTP server's
// close() would wait on it forever. Shutdown calls this first.
export function closeGateway(): void {
  clearInterval(heartbeat);
  for (const ws of wss.clients) {
    // 1001 "going away" tells the client this was a restart, so it reconnects.
    ws.close(1001, 'Server shutting down');
  }
  // A peer that never completes the close handshake is cut off instead.
  const force = setTimeout(() => {
    for (const ws of wss.clients) ws.terminate();
  }, 1000);
  force.unref();
}
