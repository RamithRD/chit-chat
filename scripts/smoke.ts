// Smoke test: builds the real containers, sends one message through them,
// restarts the app and checks the message is still there.
//
// The unit tests run the server's code on the host. This proves the thing
// that is actually shipped works: the image, the Compose file, the
// migration on boot and the healthcheck.
//
// Run with `npm run smoke`. Node runs this file directly; no build step.

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { ClientEvent, ServerEvent } from '@chitchat/shared';

// A project name and port of its own, so this never touches the containers
// or the database volume used for development.
const PROJECT = 'chitchat-smoke';
const PORT = process.env.SMOKE_PORT ?? '3100';
const HOST = `localhost:${PORT}`;

const PASSWORD = 'smoke-test-password';
const EVENT_TIMEOUT_MS = 5000;
// A first build downloads the base image and installs every dependency.
const DOCKER_TIMEOUT_MS = 10 * 60 * 1000;

// ---- Docker ----

// Output is kept back and shown only if the command fails, so a passing run
// stays at one line per step.
function compose(...args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      'docker',
      ['compose', '-p', PROJECT, ...args],
      {
        env: { ...process.env, APP_PORT: PORT },
        timeout: DOCKER_TIMEOUT_MS,
        maxBuffer: 64 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (!error) return resolve();
        const command = `docker compose ${args.join(' ')}`;
        reject(new Error(`${command} failed\n${stdout}${stderr}`));
      },
    );
  });
}

// ---- Steps ----

async function step<T>(name: string, run: () => Promise<T>): Promise<T> {
  const startedAt = Date.now();
  const seconds = () => ((Date.now() - startedAt) / 1000).toFixed(1);
  try {
    const result = await run();
    console.log(`ok    ${name} (${seconds()}s)`);
    return result;
  } catch (error) {
    console.log(`FAIL  ${name} (${seconds()}s)`);
    throw error;
  }
}

function check(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

// ---- HTTP ----

type Account = { id: string; cookie: string };

async function register(username: string): Promise<Account> {
  const res = await fetch(`http://${HOST}/api/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: PASSWORD }),
    signal: AbortSignal.timeout(EVENT_TIMEOUT_MS),
  });
  check(res.status === 201, `register ${username}: status ${res.status}`);
  const { user } = (await res.json()) as { user: { id: string } };
  // Only the "sid=..." part; the rest of Set-Cookie is for browsers.
  const cookie = res.headers.getSetCookie()[0]?.split(';')[0];
  check(cookie !== undefined, `register ${username}: no session cookie`);
  return { id: user.id, cookie };
}

// ---- WebSocket ----

type Client = {
  send: (event: ClientEvent) => void;
  // Resolves with the first event of that type, including one that has
  // already arrived. Rejects after EVENT_TIMEOUT_MS.
  next: <T extends ServerEvent['type']>(
    type: T,
  ) => Promise<Extract<ServerEvent, { type: T }>>;
  close: () => void;
};

type Waiter = { type: string; resolve: (event: ServerEvent) => void };

function connect(account: Account): Promise<Client> {
  const socket = new WebSocket(`ws://${HOST}/ws`, {
    // What a browser would send: the session cookie, and the page's origin,
    // which the server insists on matching the host.
    headers: { Cookie: account.cookie, Origin: `http://${HOST}` },
  });

  // Events are kept until someone asks for them, so nothing is missed
  // between two steps.
  const received: ServerEvent[] = [];
  const waiters: Waiter[] = [];

  socket.addEventListener('message', (message) => {
    const event = JSON.parse(String(message.data)) as ServerEvent;
    const index = waiters.findIndex((waiter) => waiter.type === event.type);
    if (index === -1) {
      received.push(event);
      return;
    }
    waiters.splice(index, 1)[0]!.resolve(event);
  });

  const client: Client = {
    send: (event) => socket.send(JSON.stringify(event)),
    next: (type) => {
      type Wanted = Extract<ServerEvent, { type: typeof type }>;
      const index = received.findIndex((event) => event.type === type);
      if (index !== -1) {
        return Promise.resolve(received.splice(index, 1)[0] as Wanted);
      }
      return new Promise<Wanted>((resolve, reject) => {
        const waiter: Waiter = {
          type,
          resolve: (event) => {
            clearTimeout(timer);
            resolve(event as Wanted);
          },
        };
        const timer = setTimeout(() => {
          waiters.splice(waiters.indexOf(waiter), 1);
          reject(new Error(`no ${type} within ${EVENT_TIMEOUT_MS}ms`));
        }, EVENT_TIMEOUT_MS);
        waiters.push(waiter);
      });
    },
    close: () => socket.close(),
  };

  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`socket did not open in ${EVENT_TIMEOUT_MS}ms`)),
      EVENT_TIMEOUT_MS,
    );
    socket.addEventListener('open', () => {
      clearTimeout(timer);
      resolve(client);
    });
    socket.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('socket failed to open'));
    });
  });
}

// ---- The test ----

async function run(): Promise<void> {
  await step('build and start the containers', () =>
    compose('up', '--detach', '--build', '--wait'),
  );

  const [sender, recipient] = await step('register two users', () =>
    Promise.all([register('smoke_sender'), register('smoke_recipient')]),
  );

  const [senderSocket, recipientSocket] = await step(
    'open a socket for each user',
    () => Promise.all([connect(sender), connect(recipient)]),
  );

  const content = `smoke ${randomUUID()}`;
  const clientMessageId = randomUUID();

  const messageId = await step('send a message and get the ack', async () => {
    senderSocket.send({
      type: 'message.send',
      clientMessageId,
      recipientId: recipient.id,
      content,
    });
    const ack = await senderSocket.next('message.ack');
    check(ack.clientMessageId === clientMessageId, 'ack is for another send');
    return ack.messageId;
  });

  await step('recipient receives message.new', async () => {
    const { message } = await recipientSocket.next('message.new');
    check(message.id === messageId, `got message ${message.id}`);
    check(message.content === content, 'content differs from what was sent');
    check(message.senderId === sender.id, 'sender id is wrong');
  });

  await step('delivered receipt reaches the sender', async () => {
    recipientSocket.send({
      type: 'message.delivered',
      senderId: sender.id,
      upToMessageId: messageId,
    });
    const status = await senderSocket.next('message.status');
    check(status.status === 'delivered', `status is ${status.status}`);
    check(status.upToMessageId === messageId, 'status is for another message');
  });

  await step('restart the app container', async () => {
    senderSocket.close();
    recipientSocket.close();
    await compose('restart', 'app');
    // Returns once the healthcheck passes again, so no guessing how long
    // the app takes to come back.
    await compose('up', '--detach', '--wait');
  });

  await step('reconnect and sync returns the message', async () => {
    // The session is in the database, so the old cookie still works.
    const socket = await connect(recipient);
    socket.send({ type: 'sync', afterMessageId: '0' });
    const result = await socket.next('sync.result');
    socket.close();
    const message = result.messages.find((m) => m.id === messageId);
    check(message !== undefined, 'the message is missing from sync.result');
    check(message.content === content, 'content changed across the restart');
    check(message.deliveredAt !== null, 'the delivered receipt was lost');
  });
}

// Removes the containers and the database volume, so every run starts
// from nothing.
const tearDown = () => compose('down', '--volumes', '--remove-orphans');

let failed = false;
try {
  // A run that was killed half way leaves its containers behind.
  await tearDown();
  await run();
} catch (error) {
  failed = true;
  console.error(error instanceof Error ? error.message : error);
  // The app's own log usually says why. Best effort: the failure above is
  // what matters.
  await new Promise<void>((resolve) => {
    execFile(
      'docker',
      ['compose', '-p', PROJECT, 'logs', '--tail', '40', 'app'],
      (_error, stdout, stderr) => {
        console.error(`--- app log ---\n${stdout}${stderr}`);
        resolve();
      },
    );
  });
} finally {
  await step('tear down', tearDown).catch((error: unknown) => {
    failed = true;
    console.error(error instanceof Error ? error.message : error);
  });
}

console.log(failed ? 'smoke test FAILED' : 'smoke test passed');
process.exit(failed ? 1 : 0);
