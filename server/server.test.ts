import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import WebSocket from 'ws';
import { createGame } from '../src/game/state';
import { fromWireState, toWireState, type ServerMessage } from '../src/net/protocol';
import { defaultAppearance } from '../src/render/appearance';
import { createLastlightServer } from './index';

const tempRoot = resolve('.tmp-tests');
mkdirSync(tempRoot, { recursive: true });
const temp = mkdtempSync(join(tempRoot, 'server-'));
const dataPath = resolve(temp, 'lastlight.sqlite');
const TEST_ORIGINS = ['http://localhost:5180', 'http://127.0.0.1:5180'];
let first: Awaited<ReturnType<typeof createLastlightServer>> | null = null;
let second: Awaited<ReturnType<typeof createLastlightServer>> | null = null;

testPartialContainerProtocol();

try {
  first = await createLastlightServer({
    port: 0,
    host: '127.0.0.1',
    dataPath,
    staticDir: null,
    publicOrigin: TEST_ORIGINS,
    ownerUsername: 'parent',
    ownerPassword: 'parent-passphrase',
    quiet: true,
  });
  const port = await first.listen();
  const origin = `http://127.0.0.1:${port}`;

  const ownerLogin = await api(origin, '/api/login', {
    method: 'POST',
    body: { username: 'parent', password: 'parent-passphrase' },
  });
  const ownerCookie = cookie(ownerLogin.response);
  const owner = ownerLogin.body.profile as { id: string };

  const alternateOriginLogin = await rawApi(origin, '/api/login', {
    method: 'POST',
    origin: TEST_ORIGINS[1],
    body: { username: 'parent', password: 'parent-passphrase' },
  });
  assert.equal(alternateOriginLogin.response.status, 200, 'both dev loopback origins should work');

  const created = await api(origin, '/api/rooms', {
    method: 'POST',
    cookie: ownerCookie,
    body: {
      mode: 'survival',
      locationId: 'village',
      threatId: 'zombie',
      seed: 12345,
    },
  });
  assert.equal(created.response.status, 201);
  const token = String(created.body.token);

  const childRegistration = await api(origin, '/api/register', {
    method: 'POST',
    body: { username: 'daughter', password: 'daughter-passphrase', joinToken: token },
  });
  assert.equal(childRegistration.response.status, 201);
  const childCookie = cookie(childRegistration.response);
  const child = childRegistration.body.profile as { id: string; appearance: { name: string } };

  const raceRoom = await api(origin, '/api/rooms', {
    method: 'POST',
    cookie: ownerCookie,
    body: {
      mode: 'survival',
      locationId: 'village',
      threatId: 'zombie',
      seed: 54321,
    },
  });
  const raceToken = String(raceRoom.body.token);
  const raceResults = await Promise.all([
    rawApi(origin, '/api/register', {
      method: 'POST',
      body: { username: 'racer-one', password: 'racer-passphrase', joinToken: raceToken },
    }),
    rawApi(origin, '/api/register', {
      method: 'POST',
      body: { username: 'racer-two', password: 'racer-passphrase', joinToken: raceToken },
    }),
  ]);
  assert.deepEqual(
    raceResults.map((result) => result.response.status).sort(),
    [201, 403],
    'only one concurrent registration should claim the open seat',
  );
  assert.equal(first.db.userCount(), 3, 'the losing registration must not create an account');

  const updatedAppearance = { ...child.appearance, name: 'Starlight' };
  const saved = await api(origin, '/api/profile', {
    method: 'PUT',
    cookie: childCookie,
    body: { speciesId: 'human', appearance: updatedAppearance },
  });
  assert.equal((saved.body.profile as { appearance: { name: string } }).appearance.name, 'Starlight');

  const hostSocket = await connect(origin, token, ownerCookie);
  const childSocket = await connect(origin, token, childCookie);
  assert.match(hostSocket.ws.extensions, /permessage-deflate/);
  await hostSocket.waitFor('lobby');
  await childSocket.waitFor('lobby');
  childSocket.ws.send(JSON.stringify({ type: 'ping', id: 7, sentAt: 123.5 }));
  const pong = await childSocket.waitFor('pong');
  assert.equal(pong.id, 7);
  assert.equal(pong.sentAt, 123.5);
  childSocket.ws.send('null');
  const malformed = await childSocket.waitFor('error');
  assert.equal(malformed.message, 'Malformed message.');
  hostSocket.ws.send(JSON.stringify({ type: 'start' }));

  const initial = await hostSocket.waitFor('state');
  assert.equal(initial.type, 'state');
  if (initial.type !== 'state') throw new Error('expected state');
  assert(initial.state.world, 'the first state should carry static world data');
  const initialState = fromWireState(initial.state);
  assert.equal(initialState.players.length, 2);
  assert(initialState.players.some((player) => player.id === owner.id));
  assert(initialState.players.some((player) => player.id === child.id));
  const childStartX = initialState.players.find((player) => player.id === child.id)!.pos.x;

  const compact = await hostSocket.waitFor('state');
  assert.equal(compact.state.world, null, 'later states should not repeat static world data');
  assert(
    JSON.stringify(compact).length < 2_500,
    `dynamic state should stay compact, got ${JSON.stringify(compact).length} bytes`,
  );

  childSocket.ws.send(
    JSON.stringify({
      type: 'input',
      command: { move: { x: 1, y: 0 }, interactHeld: false, actions: [] },
    }),
  );
  const moved = await hostSocket.waitFor(
    'state',
    (message) =>
      message.type === 'state' &&
      (message.state.players.find((player) => player[0] === child.id)?.[2] ?? childStartX) >
        childStartX,
  );
  assert.equal(moved.type, 'state');
  const expired = await hostSocket.waitFor(
    'state',
    (message) => message.type === 'state' && message.state.elapsed >= moved.state.elapsed + 0.4,
  );
  const expiredX = expired.state.players.find((player) => player[0] === child.id)![2];
  const stopped = await hostSocket.waitFor(
    'state',
    (message) => message.type === 'state' && message.state.elapsed >= expired.state.elapsed + 0.15,
  );
  assert.equal(
    stopped.state.players.find((player) => player[0] === child.id)![2],
    expiredX,
    'movement should stop when the server input lease expires',
  );

  const rejected = await rejectedConnection(origin, token, 'expired-session');
  assert.equal(rejected.code, 1008);
  assert.equal(rejected.reason, 'Your session expired. Sign in again.');
  const rejectedOrigin = await rejectedConnection(
    origin,
    token,
    ownerCookie,
    'http://invalid.example',
  );
  assert.equal(rejectedOrigin.code, 1008);
  assert.equal(rejectedOrigin.reason, 'Invalid request origin.');

  for (let attempt = 0; attempt < 10; attempt++) {
    const failed = await rawApi(origin, '/api/login', {
      method: 'POST',
      forwardedFor: '198.51.100.10',
      body: { username: 'missing-user', password: 'not-the-password' },
    });
    assert.equal(failed.response.status, 401);
  }
  const limited = await rawApi(origin, '/api/login', {
    method: 'POST',
    forwardedFor: '198.51.100.10',
    body: { username: 'missing-user', password: 'not-the-password' },
  });
  assert.equal(limited.response.status, 429);
  const otherClient = await rawApi(origin, '/api/login', {
    method: 'POST',
    forwardedFor: '198.51.100.11',
    body: { username: 'parent', password: 'parent-passphrase' },
  });
  assert.equal(otherClient.response.status, 200, 'one forwarded client must not lock out another');

  const abandoned = await api(origin, '/api/rooms', {
    method: 'POST',
    cookie: ownerCookie,
    body: {
      mode: 'survival',
      locationId: 'village',
      threatId: 'zombie',
      seed: 67890,
    },
  });
  const abandonedToken = String(abandoned.body.token);
  assert(first.rooms.info(abandonedToken));
  first.rooms.pruneEmpty(Number.MAX_SAFE_INTEGER);
  assert.equal(first.rooms.info(abandonedToken), null, 'expired empty rooms should be reclaimed');
  assert(first.rooms.info(token), 'a connected room must survive cleanup');

  hostSocket.ws.close();
  childSocket.ws.close();
  const firstRooms = first.rooms;
  await first.close();
  assert.equal(firstRooms.info(token), null, 'server shutdown should release all rooms');
  first = null;

  second = await createLastlightServer({
    port: 0,
    host: '127.0.0.1',
    dataPath,
    staticDir: null,
    publicOrigin: TEST_ORIGINS,
    quiet: true,
  });
  const secondPort = await second.listen();
  const relogin = await api(`http://127.0.0.1:${secondPort}`, '/api/login', {
    method: 'POST',
    body: { username: 'daughter', password: 'daughter-passphrase' },
  });
  assert.equal(
    (relogin.body.profile as { appearance: { name: string } }).appearance.name,
    'Starlight',
  );

  console.log(
    'Server test ok: protocol, auth hardening, input lease, room cleanup and persistence',
  );
} finally {
  if (first) await first.close();
  if (second) await second.close();
  rmSync(temp, { recursive: true, force: true });
}

function testPartialContainerProtocol(): void {
  const state = createGame(
    { mode: 'survival', locationId: 'village', threatId: 'zombie', seed: 24680 },
    [
      {
        id: 'protocol-player',
        username: 'protocol-player',
        speciesId: 'human',
        appearance: defaultAppearance(),
      },
    ],
    'container-protocol',
  );
  const baseline = new Map(state.containers.map((container) => [container.id, container.amount]));
  const initialWire = JSON.parse(
    JSON.stringify(toWireState(state, true, baseline)),
  ) as ReturnType<typeof toWireState>;
  const initial = fromWireState(initialWire);
  const container = state.containers[0]!;
  container.amount = Math.max(0.5, container.amount / 2);
  container.searched = false;
  const update = JSON.parse(
    JSON.stringify(toWireState(state, false, baseline)),
  ) as ReturnType<typeof toWireState>;
  assert.deepEqual(update.containerAmounts, [[container.id, container.amount]]);
  const reconstructed = fromWireState(update, initial);
  assert.equal(reconstructed.containers[0]!.amount, container.amount);
  assert.equal(reconstructed.containers[0]!.searched, false);
}

interface ApiOptions {
  method: 'POST' | 'PUT';
  body: Record<string, unknown>;
  cookie?: string;
  origin?: string;
  forwardedFor?: string;
}

async function api(origin: string, path: string, options: ApiOptions) {
  const result = await rawApi(origin, path, options);
  assert(result.response.ok, `${path}: ${JSON.stringify(result.body)}`);
  return result;
}

async function rawApi(origin: string, path: string, options: ApiOptions) {
  const response = await fetch(`${origin}${path}`, {
    method: options.method,
    headers: {
      'Content-Type': 'application/json',
      Origin: options.origin ?? TEST_ORIGINS[0],
      ...(options.cookie ? { Cookie: options.cookie } : {}),
      ...(options.forwardedFor ? { 'X-Forwarded-For': options.forwardedFor } : {}),
    },
    body: JSON.stringify(options.body),
  });
  const body = (await response.json()) as Record<string, unknown>;
  return { response, body };
}

function cookie(response: Response): string {
  const value = response.headers.get('set-cookie');
  assert(value, 'response should set a session cookie');
  return value.split(';')[0]!;
}

async function connect(origin: string, token: string, sessionCookie: string) {
  const messages: ServerMessage[] = [];
  const waiters: Array<() => void> = [];
  const ws = new WebSocket(`${origin.replace('http', 'ws')}/ws?room=${token}`, {
    headers: { Cookie: sessionCookie, Origin: TEST_ORIGINS[0] },
  });
  ws.on('message', (data) => {
    messages.push(JSON.parse(data.toString()) as ServerMessage);
    for (const wake of waiters.splice(0)) wake();
  });
  await new Promise<void>((resolveOpen, reject) => {
    ws.once('open', resolveOpen);
    ws.once('error', reject);
  });
  return {
    ws,
    async waitFor<T extends ServerMessage['type']>(
      type: T,
      predicate: (message: ServerMessage) => boolean = () => true,
    ): Promise<Extract<ServerMessage, { type: T }>> {
      const started = Date.now();
      while (Date.now() - started < 4_000) {
        const index = messages.findIndex((message) => message.type === type && predicate(message));
        if (index >= 0) return messages.splice(index, 1)[0] as Extract<ServerMessage, { type: T }>;
        await new Promise<void>((resolveWait) => {
          const timer = setTimeout(resolveWait, 100);
          waiters.push(() => {
            clearTimeout(timer);
            resolveWait();
          });
        });
      }
      throw new Error(`Timed out waiting for ${type}`);
    },
  };
}

async function rejectedConnection(
  origin: string,
  token: string,
  sessionCookie: string,
  requestOrigin = TEST_ORIGINS[0],
) {
  const ws = new WebSocket(`${origin.replace('http', 'ws')}/ws?room=${token}`, {
    headers: { Cookie: sessionCookie, Origin: requestOrigin },
  });
  return new Promise<{ code: number; reason: string }>((resolveClose, reject) => {
    ws.once('close', (code, reason) => resolveClose({ code, reason: reason.toString() }));
    ws.once('error', reject);
  });
}
