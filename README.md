# ChitChat

A realtime 1-1 messaging app.

Two signed in users can chat instantly across browser windows. A message is never lost and never shown twice, including when the connection drops or the server restarts mid-send.

- **Stack:** TypeScript, Node, Express, PostgreSQL, React
- **Protocol:** [docs/PROTOCOL.md](docs/PROTOCOL.md)
- **Demo video:** https://drive.google.com/file/d/19kIv3U1WATZ-06gRO-12u3dWDB8vvcHC/view?usp=sharing
## Run it

You just need Docker

```bash
docker compose up --build
```

- Open http://localhost:3000 in a normal window and sign in as `alice`
- Open a private window and sign in as `bob`
- The password for both is `chitchat-demo`
- You can also register your own accounts

The demo accounts exist only because `docker-compose.yml` sets`SEED_DEMO_USERS=true`. It is off by default and is not something I would ship.

## Things to try:

1. **Send both ways.** Messages appear on the other side with no refresh
2. **Watch the ticks.** One tick is saved, two is delivered, two in blue is read
3. **Open a second tab as the same user.** Both tabs stay in step.
4. **Break the connection.** Run `docker compose stop app`. Both windows show
   "Reconnecting…". Send a message, which waits as "Sending…". Run
   `docker compose start app`. The message arrives once.
5. **Log out in one tab.** Other tabs on the same session return to the login
   screen.
   Step 4 is the one the design is built around.

## How it works

```mermaid
flowchart LR
  subgraph Browser
    UI[React UI] --> State[chatState reducer]
    State --> Sock[socket.ts<br/>reconnect, outbox, sync]
  end
  subgraph Server
    GW[gateway<br/>who may connect] --> Parse[parser<br/>is the frame valid]
    Parse --> H[handlers<br/>who gets told]
    H --> Svc[message service<br/>SQL only]
    HTTP[HTTP routes<br/>auth, contacts, history]
  end
  Sock <-->|WebSocket| GW
  UI -->|fetch| HTTP
  Svc --> DB[(PostgreSQL)]
  HTTP --> DB
```

### The path of one message

1. The tab creates a `clientMessageId` (UUID) and sends `message.send`.
2. The server takes the sender from the session.
3. The message is saved, database assigns its id, which is also its order.
4. The sending tab gets `message.ack`. The recipient's tabs and the sender's other tabs, get `message.new`.
5. The recipient's tab replies `message.delivered`, then `message.read` when the chat is open. The sender gets `message.status` and the ticks update.

### When the connection drops

1. The client keeps every unacknowledged send in an outbox.
2. On reconnect it sends `sync` with the last message id it has and receives what it missed.
3. It then resends the outbox with the **same** `clientMessageId`s.
4. The database has a unique rule on `(sender_id, client_message_id)`. A message that was already saved is acknowledged again and not saved twice.

### Layout

```
shared/   Protocol types and limits, used by both sides
server/   src/auth       accounts, sessions, cookies
          src/realtime   gateway, parser, handlers, message service
          src/chat       contacts and history routes
          src/db         pool, migrations
client/   src/socket.ts  the connection
          src/chatState.ts  a pure reducer over every server event
          src/components    the UI
docs/     PROTOCOL.md    the contract between client and server
```

## Decisions and trade-offs

1. **`ws` for transport only.** `ws` implements the WebSocket handshake and framing. Everything that makes this a messaging system is
written here: who is connected, routing, acknowledgements, duplicate protection, ordering, catch-up and presence.

2. **The protocol came first.** `docs/PROTOCOL.md` was written before the code and `shared/src/protocol.ts` mirrors it. Both sides import the same types, so adding an event starts with one type and the compiler points to every place that must handle it.

3. **Save before deliver.** A message is written to the database before anyone is told. If the server stops right after, the recipient still gets it on their next sync.

4. **The client names each send.** A `clientMessageId` makes sending safe to repeat, which is what lets the client retry without thinking.

5. **The server decides identity, ids, order and time.** A client cannot send as someone else, backdate a message, or mark another person's messages as read.

6. **Frames from one socket are handled one at a time.** Handlers wait on the database, so two quick sends could otherwise be saved in the wrong order.

7. **Sessions in PostgreSQL with an httpOnly cookie, not JWTs.** A session can be revoked, it survives a server restart and the same cookie authenticates the WebSocket upgrade. Only a hash of the token is stored. `SameSite=Lax` and an`Origin` check on the upgrade stop other sites from using the cookie.

8. **Plain SQL, no ORM.** The schema is just three tables and the important rules live in the database as constraints.

9. **Validation by hand, no schema library used.** There are only five client events and I wanted exact error codes. With many more events I would move to a schema library (like ZOD) so the types and the checks share one source.

10. **Mantine for the UI.** A component library gave a consistent dark theme with little custom CSS.

## Known limitations

- **One server instance.** The registry of open sockets is in memory. See "Path to production".
- **Catch-up works by message id.** A delivered or read change to an older message while a tab was offline is not replayed. It corrects itself when the chat's history is next loaded.
- **A recipient who signs in with unread messages reports them as delivered only when the chat is opened.** A fresh tab holds an unread count, not the messages, so the sender truthfully sees one tick until then.
- **An expired session does not close its open sockets.** Logging out does.
- **No rate limit on login and expired sessions are never deleted.**
- **Presence goes to every connected user, and the contact list is everyone.** Both would need to be limited to contacts at scale.
- **Messages are stored as plain text.** There is no end-to-end encryption.

## Path to production

1. **More than one instance.** Publish each event to a shared bus (Redis pub/sub or PostgreSQL `LISTEN/NOTIFY`) so the instance holding the
   recipient's socket can deliver it. Sessions are already in the database, so no sticky sessions are needed.
2. **TLS** in front, with `COOKIE_SECURE=true`.
3. **Observability:** structured logs, metrics for connections, send latency and resend rate, and alerts.
4. **Abuse controls:** login rate limiting, limits per user as well as per socket and a job to delete expired sessions.
5. **Contacts** in place of a global user list, with presence limited to them.
6. **Browser tests** for the main flows and load tests for fan-out.

## Development

```bash
npm install
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d db
npm run dev        # server and client with reload, client on :5173
npm test           # needs the database running
npm run smoke      # builds the containers and tests them end to end
```

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | set in Compose | PostgreSQL connection |
| `PORT` | `3000` | HTTP and WebSocket port |
| `COOKIE_SECURE` | `false` | Set to `true` behind HTTPS |
| `SEED_DEMO_USERS` | `false` | Creates `alice` and `bob` for local demos |

## Testing

- **Unit tests** for the parser, password hashing, cookies, the client reducer and the client socket (with a fake WebSocket and fake timers).
- **Integration tests** against a real PostgreSQL with real sockets and no mocks: resends, bursts arriving in order, multi-tab delivery, catch-up, and that a user cannot act on other people's messages.
- **A smoke test** that builds the containers, sends a message between two users, restarts the app and checks the message survives.
- CI runs all of it on every pull request

## How AI was used

- **I decided the design.** The protocol, the schema, the delivery guarantees and each trade-off above were worked out before code was written, with Claude as a reviewer.
- **A Claude agent drafted most of the implementation,** one branch at a time, from written prompts that set the scope, the rules and the tests.
- **I reviewed changes before committing it,** tested it by hand in the browser and in Docker and sent back what was wrong.
- **`AGENTS.md`** holds the standing rules the agent worked under.

## Repository conventions

- `main` holds releases. Work happens on short branches merged into `dev` by pull request and `dev` is promoted to `main` at milestones.
- Commits are `Area: Short imperative description`, with areas such as`Realtime`, `Messaging`, `Auth`, `Client`, `Test`, `Docs` and `Infra`.
- CI must pass before a merge.

