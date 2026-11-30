import type { WebSocket } from 'ws';

const socketsByUser = new Map<string, Set<WebSocket>>();

// Returned for users with no open sockets, so callers can loop without checking for undefined
const NO_SOCKETS: ReadonlySet<WebSocket> = new Set();

// cameOnline is true when this is the user's first socket, so the caller knows to announce that they are online
export function addSocket(
  userId: string,
  socket: WebSocket,
): { cameOnline: boolean } {
  let sockets = socketsByUser.get(userId);

  // No entry indicates the user had no open sockets, so this is their first
  const cameOnline = sockets === undefined;

  if (sockets === undefined) {
    sockets = new Set();
    socketsByUser.set(userId, sockets);
  }

  sockets.add(socket);

  return { cameOnline };
}

// wentOffline is true when this was the user's last socket, so the caller knows to announce that they are offline
export function removeSocket(
  userId: string,
  socket: WebSocket,
): { wentOffline: boolean } {
  const sockets = socketsByUser.get(userId);

  // A close can fire for a socket that was never added
  if (sockets === undefined) return { wentOffline: false };

  // Set.delete returns false when the socket was not in the set
  const wasRemoved = sockets.delete(socket);

  if (sockets.size > 0) return { wentOffline: false };

  // Drop the empty entry, so "has an entry" always means "is online"
  socketsByUser.delete(userId);
  return { wentOffline: wasRemoved };
}

export function socketsOf(userId: string): ReadonlySet<WebSocket> {
  return socketsByUser.get(userId) ?? NO_SOCKETS;
}

export function isOnline(userId: string): boolean {
  return socketsByUser.has(userId);
}

export function onlineUserIds(): string[] {
  return [...socketsByUser.keys()];
}
