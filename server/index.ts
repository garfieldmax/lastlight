import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import { LOCATIONS } from '../src/content/locations';
import { MODES } from '../src/content/modes';
import type { Setup } from '../src/game/types';
import type { AccountProfile } from '../src/net/protocol';
import {
  ACCESSORIES,
  HAIR_STYLES,
  PATTERNS,
  WING_STYLES,
  type Appearance,
} from '../src/render/appearance';
import { LastlightDatabase } from './database';
import { RoomManager } from './rooms';

const COOKIE = 'lastlight_session';
const JSON_LIMIT = 24 * 1024;
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

export interface ServerOptions {
  port?: number;
  host?: string;
  dataPath?: string;
  staticDir?: string | null;
  publicOrigin?: string | string[] | null;
  ownerUsername?: string | null;
  ownerPassword?: string | null;
  quiet?: boolean;
}

export async function createLastlightServer(options: ServerOptions = {}) {
  const port = options.port ?? Number(process.env.PORT ?? 3000);
  const host = options.host ?? process.env.HOST ?? '127.0.0.1';
  const dataPath = resolve(options.dataPath ?? process.env.LASTLIGHT_DB ?? 'data/lastlight.sqlite');
  const staticDir =
    options.staticDir === undefined
      ? resolve(process.env.LASTLIGHT_STATIC ?? 'dist')
      : options.staticDir
        ? resolve(options.staticDir)
        : null;
  const publicOrigins = normalizeOrigins(options.publicOrigin ?? process.env.LASTLIGHT_ORIGIN ?? null);
  const publicOrigin = publicOrigins[0] ?? null;
  const db = new LastlightDatabase(dataPath);
  const rooms = new RoomManager();
  const limiter = new LoginLimiter();

  if (db.userCount() === 0) {
    const username = options.ownerUsername ?? process.env.LASTLIGHT_OWNER_USERNAME ?? null;
    const password = options.ownerPassword ?? process.env.LASTLIGHT_OWNER_PASSWORD ?? null;
    if (!username || !password) {
      db.close();
      rooms.close();
      throw new Error(
        'No accounts exist. Set LASTLIGHT_OWNER_USERNAME and LASTLIGHT_OWNER_PASSWORD for the first start.',
      );
    }
    await db.createUser(username, password);
    if (!options.quiet) console.log(`Created owner account "${username}".`);
  }

  const server = createServer((request, response) => {
    void handleHttp(request, response).catch((error: unknown) => {
      if (!options.quiet) console.error(error);
      if (!response.headersSent) json(response, 500, { error: 'Server error.' });
      else response.end();
    });
  });
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: JSON_LIMIT,
    perMessageDeflate: {
      threshold: 256,
      concurrencyLimit: 4,
      zlibDeflateOptions: { level: 3, memLevel: 7 },
    },
  });

  server.on('upgrade', (request, socket, head) => {
    const url = requestUrl(request);
    if (url.pathname !== '/ws') return socket.destroy();
    if (!allowsOrigin(request, publicOrigins)) {
      return rejectUpgrade(wss, request, socket, head, 'Invalid request origin.');
    }
    const profile = db.getSession(readCookie(request, COOKIE));
    const token = url.searchParams.get('room');
    if (!profile) return rejectUpgrade(wss, request, socket, head, 'Your session expired. Sign in again.');
    if (!token) return rejectUpgrade(wss, request, socket, head, 'Missing room invite.');
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
      rooms.connect(profile, token, ws);
    });
  });

  const heartbeat = setInterval(() => {
    for (const socket of wss.clients as Set<LiveSocket>) {
      if (!socket.alive) {
        socket.terminate();
        continue;
      }
      socket.alive = false;
      socket.ping();
    }
  }, 30_000);
  heartbeat.unref();
  wss.on('connection', (socket: LiveSocket) => {
    socket.alive = true;
    socket.on('pong', () => {
      socket.alive = true;
    });
  });

  async function handleHttp(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const method = request.method ?? 'GET';
    const url = requestUrl(request);
    if (url.pathname.startsWith('/api/')) {
      response.setHeader('Cache-Control', 'no-store');
      if (isMutation(method) && !allowsOrigin(request, publicOrigins)) {
        return json(response, 403, { error: 'Invalid request origin.' });
      }
    }

    if (method === 'GET' && url.pathname === '/api/session') {
      return json(response, 200, { profile: db.getSession(readCookie(request, COOKIE)) });
    }

    if (method === 'POST' && url.pathname === '/api/login') {
      const key = clientAddress(request);
      if (!limiter.allow(key)) return json(response, 429, { error: 'Too many attempts. Try again soon.' });
      const body = await readJson(request);
      const profile = await db.authenticate(String(body.username ?? ''), String(body.password ?? ''));
      if (!profile) return json(response, 401, { error: 'Invalid username or password.' });
      limiter.clear(key);
      setSessionCookie(response, db.createSession(profile.id), isSecure(request));
      return json(response, 200, { profile });
    }

    if (method === 'POST' && url.pathname === '/api/register') {
      const body = await readJson(request);
      const token = String(body.joinToken ?? '');
      const claim = rooms.claimRegistration(token);
      if (!claim) {
        return json(response, 403, { error: 'This invite is invalid or has already been used.' });
      }
      try {
        const profile = await db.createUser(String(body.username ?? ''), String(body.password ?? ''));
        if (!rooms.reserveRegistration(profile, claim)) {
          db.deleteUser(profile.id);
          return json(response, 409, { error: 'The room filled while the account was being created.' });
        }
        setSessionCookie(response, db.createSession(profile.id), isSecure(request));
        return json(response, 201, { profile });
      } catch (error) {
        return json(response, 400, { error: errorMessage(error) });
      } finally {
        rooms.releaseRegistration(claim);
      }
    }

    if (method === 'POST' && url.pathname === '/api/logout') {
      db.deleteSession(readCookie(request, COOKIE));
      clearSessionCookie(response, isSecure(request));
      return json(response, 200, { ok: true });
    }

    if (method === 'PUT' && url.pathname === '/api/profile') {
      const profile = requireProfile(request, response, db);
      if (!profile) return;
      try {
        const body = await readJson(request);
        const parsed = parseProfile(body);
        return json(response, 200, {
          profile: db.updateProfile(profile.id, parsed.speciesId, parsed.appearance),
        });
      } catch (error) {
        return json(response, 400, { error: errorMessage(error) });
      }
    }

    if (method === 'POST' && url.pathname === '/api/rooms') {
      const profile = requireProfile(request, response, db);
      if (!profile) return;
      try {
        const setup = parseSetup(await readJson(request));
        const origin = publicOrigin ?? requestOrigin(request);
        return json(response, 201, rooms.create(profile, setup, origin));
      } catch (error) {
        return json(response, 400, { error: errorMessage(error) });
      }
    }

    const roomMatch = /^\/api\/rooms\/([A-Za-z0-9_-]+)$/.exec(url.pathname);
    if (method === 'GET' && roomMatch) {
      const info = rooms.info(roomMatch[1]!);
      return info
        ? json(response, 200, info)
        : json(response, 404, { error: 'That room no longer exists.' });
    }

    if (url.pathname.startsWith('/api/')) return json(response, 404, { error: 'Not found.' });
    if (!staticDir) return json(response, 404, { error: 'Not found.' });
    serveStatic(response, staticDir, url.pathname);
  }

  return {
    db,
    rooms,
    server,
    port,
    host,
    async listen(): Promise<number> {
      await new Promise<void>((resolveListen, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          resolveListen();
        });
      });
      const address = server.address();
      const actualPort = typeof address === 'object' && address ? address.port : port;
      if (!options.quiet) console.log(`Lastlight server listening on http://${host}:${actualPort}`);
      return actualPort;
    },
    async close(): Promise<void> {
      clearInterval(heartbeat);
      rooms.close();
      for (const socket of wss.clients) socket.terminate();
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
      await new Promise<void>((resolveClose) => wss.close(() => resolveClose()));
      db.close();
    },
  };
}

interface LiveSocket extends WebSocket {
  alive: boolean;
}

class LoginLimiter {
  private attempts = new Map<string, number[]>();

  allow(key: string): boolean {
    const cutoff = Date.now() - 60_000;
    const current = (this.attempts.get(key) ?? []).filter((time) => time >= cutoff);
    if (current.length >= 10) return false;
    current.push(Date.now());
    this.attempts.set(key, current);
    return true;
  }

  clear(key: string): void {
    this.attempts.delete(key);
  }
}

function parseSetup(value: Record<string, unknown>): Setup {
  const mode = MODES.find((candidate) => candidate.id === value.mode && candidate.playable);
  const location = LOCATIONS.find(
    (candidate) => candidate.id === value.locationId && candidate.playable,
  );
  const threat = mode?.threats.find((candidate) => candidate.id === value.threatId);
  const seed = Number(value.seed);
  if (!mode || !location || !threat || !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
    throw new Error('Invalid run setup.');
  }
  return { mode: mode.id, locationId: location.id, threatId: threat.id, seed };
}

function parseProfile(value: Record<string, unknown>): Pick<AccountProfile, 'speciesId' | 'appearance'> {
  const speciesId = String(value.speciesId ?? '');
  const species = MODES.flatMap((mode) => mode.species).find((candidate) => candidate.id === speciesId);
  const source = value.appearance as Partial<Appearance> | null;
  if (!species || !source || species.kind !== source.kind) throw new Error('Invalid character body.');
  const allowedHair = new Set(HAIR_STYLES.map((item) => item.id));
  const allowedAccessories = new Set(ACCESSORIES.map((item) => item.id));
  const allowedPatterns = new Set(PATTERNS.map((item) => item.id));
  const allowedWings = new Set(WING_STYLES.map((item) => item.id));
  if (
    typeof source.name !== 'string' ||
    source.name.length < 1 ||
    source.name.length > 14 ||
    !allowedHair.has(source.hair!) ||
    !allowedAccessories.has(source.accessory!) ||
    !allowedPatterns.has(source.pattern!) ||
    !allowedWings.has(source.wings!) ||
    !validScale(source.height, 0.82, 1.18) ||
    !validScale(source.build, 0.82, 1.25)
  ) {
    throw new Error('Invalid character customization.');
  }
  for (const key of [
    'skin',
    'hairColor',
    'eyes',
    'shirt',
    'pants',
    'shoes',
    'wingColor',
    'accessoryColor',
  ] as const) {
    if (typeof source[key] !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(source[key]!)) {
      throw new Error('Invalid character color.');
    }
  }
  return { speciesId, appearance: source as Appearance };
}

function validScale(value: unknown, min: number, max: number): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function requireProfile(
  request: IncomingMessage,
  response: ServerResponse,
  db: LastlightDatabase,
): AccountProfile | null {
  const profile = db.getSession(readCookie(request, COOKIE));
  if (!profile) json(response, 401, { error: 'Sign in first.' });
  return profile;
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > JSON_LIMIT) throw new Error('Request is too large.');
    chunks.push(buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
  } catch {
    throw new Error('Invalid JSON.');
  }
}

function json(response: ServerResponse, status: number, body: unknown): void {
  const encoded = JSON.stringify(body);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(encoded),
  });
  response.end(encoded);
}

function serveStatic(response: ServerResponse, root: string, pathname: string): void {
  const requested = pathname === '/' || pathname.startsWith('/join/') ? '/index.html' : pathname;
  const clean = normalize(requested).replace(/^(\.\.[/\\])+/, '').replace(/^[/\\]+/, '');
  let path = resolve(join(root, clean));
  if (!path.startsWith(resolve(root)) || !existsSync(path)) path = resolve(join(root, 'index.html'));
  if (!existsSync(path)) return json(response, 404, { error: 'Client build not found.' });
  const content = readFileSync(path);
  response.writeHead(200, {
    'Content-Type': MIME[extname(path)] ?? 'application/octet-stream',
    'Content-Length': content.length,
  });
  response.end(content);
}

function requestUrl(request: IncomingMessage): URL {
  return new URL(request.url ?? '/', requestOrigin(request));
}

function requestOrigin(request: IncomingMessage): string {
  const proto = String(request.headers['x-forwarded-proto'] ?? 'http').split(',')[0]!.trim();
  const host = String(request.headers['x-forwarded-host'] ?? request.headers.host ?? 'localhost');
  return `${proto}://${host}`;
}

function clientAddress(request: IncomingMessage): string {
  const forwarded = request.headers['x-forwarded-for'];
  const value = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  return value?.split(',')[0]?.trim() || request.socket.remoteAddress || 'unknown';
}

function allowsOrigin(request: IncomingMessage, allowed: readonly string[]): boolean {
  return allowed.length === 0 || allowed.includes(trimSlash(request.headers.origin ?? null) ?? '');
}

function isSecure(request: IncomingMessage): boolean {
  return String(request.headers['x-forwarded-proto'] ?? '').split(',')[0] === 'https';
}

function isMutation(method: string): boolean {
  return method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
}

function readCookie(request: IncomingMessage, name: string): string | null {
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

function setSessionCookie(response: ServerResponse, token: string, secure: boolean): void {
  response.setHeader(
    'Set-Cookie',
    `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}${secure ? '; Secure' : ''}`,
  );
}

function clearSessionCookie(response: ServerResponse, secure: boolean): void {
  response.setHeader(
    'Set-Cookie',
    `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`,
  );
}

function trimSlash(value: string | null): string | null {
  return value?.replace(/\/$/, '') ?? null;
}

function normalizeOrigins(value: string | string[] | null): string[] {
  const values = Array.isArray(value) ? value : value ? [value] : [];
  return values.map((origin) => trimSlash(origin)).filter((origin): origin is string => !!origin);
}

function rejectUpgrade(
  wss: WebSocketServer,
  request: IncomingMessage,
  socket: Parameters<WebSocketServer['handleUpgrade']>[1],
  head: Buffer,
  reason: string,
): void {
  wss.handleUpgrade(request, socket, head, (ws) => ws.close(1008, reason));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Invalid request.';
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const app = await createLastlightServer();
  await app.listen();
}
