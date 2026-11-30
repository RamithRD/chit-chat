// Getting a ServerEvent onto sockets. Shared by the gateway, which announces
// presence, and the handlers, which announce everything else.

import type { WebSocket } from 'ws';
import type { ServerEvent } from '@chitchat/shared';
import { socketsOf } from './registry.js';

export function send(ws: WebSocket, event: ServerEvent): void {
  // A socket can close between the decision to send and the send itself.
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(event));
}

// exceptSocket is for the tab that caused the event: it gets its own reply
// (an ack, for example) and should not also be told what it just did.
export function sendToUser(
  userId: string,
  event: ServerEvent,
  exceptSocket?: WebSocket,
): void {
  for (const ws of socketsOf(userId)) {
    if (ws === exceptSocket) continue;
    send(ws, event);
  }
}
