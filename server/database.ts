import { createHash, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import type { AccountProfile } from '../src/net/protocol';
import { defaultAppearance, type Appearance } from '../src/render/appearance';

const SESSION_SECONDS = 60 * 60 * 24 * 30;
const SCRYPT_COST = 16_384;

interface UserRow {
  id: string;
  username: string;
  password_hash: string;
  species_id: string;
  appearance_json: string;
}

export class LastlightDatabase {
  private db: Database.Database;

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        species_id TEXT NOT NULL,
        appearance_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS sessions_user_id ON sessions(user_id);
      CREATE INDEX IF NOT EXISTS sessions_expires_at ON sessions(expires_at);
    `);
    this.deleteExpiredSessions();
  }

  userCount(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number };
    return row.count;
  }

  async createUser(username: string, password: string): Promise<AccountProfile> {
    validateCredentials(username, password);
    const id = randomUUID();
    const appearance = { ...defaultAppearance(), name: username.slice(0, 14) };
    const now = Date.now();
    const passwordHash = await hashPassword(password);
    try {
      this.db
        .prepare(
          `INSERT INTO users
             (id, username, password_hash, species_id, appearance_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, username, passwordHash, 'human', JSON.stringify(appearance), now, now);
    } catch (error) {
      if (error instanceof Error && error.message.includes('UNIQUE')) {
        throw new Error('That username is already taken.');
      }
      throw error;
    }
    return { id, username, speciesId: 'human', appearance };
  }

  async authenticate(username: string, password: string): Promise<AccountProfile | null> {
    const row = this.db
      .prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE')
      .get(username) as UserRow | undefined;
    if (!row || !(await verifyPassword(password, row.password_hash))) return null;
    return rowToProfile(row);
  }

  createSession(userId: string): string {
    const token = randomBytes(32).toString('base64url');
    this.db
      .prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .run(hashToken(token), userId, Date.now() + SESSION_SECONDS * 1000);
    return token;
  }

  getSession(token: string | null): AccountProfile | null {
    if (!token) return null;
    const row = this.db
      .prepare(
        `SELECT u.* FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ?`,
      )
      .get(hashToken(token), Date.now()) as UserRow | undefined;
    return row ? rowToProfile(row) : null;
  }

  deleteSession(token: string | null): void {
    if (token) this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
  }

  getProfile(userId: string): AccountProfile | null {
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as
      | UserRow
      | undefined;
    return row ? rowToProfile(row) : null;
  }

  deleteUser(userId: string): void {
    this.db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  }

  updateProfile(userId: string, speciesId: string, appearance: Appearance): AccountProfile {
    this.db
      .prepare(
        `UPDATE users SET species_id = ?, appearance_json = ?, updated_at = ? WHERE id = ?`,
      )
      .run(speciesId, JSON.stringify(appearance), Date.now(), userId);
    const profile = this.getProfile(userId);
    if (!profile) throw new Error('Account no longer exists.');
    return profile;
  }

  close(): void {
    this.db.close();
  }

  private deleteExpiredSessions(): void {
    this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
  }
}

export function validateCredentials(username: string, password: string): void {
  if (!/^[A-Za-z0-9_-]{3,24}$/.test(username)) {
    throw new Error('Username must be 3–24 letters, numbers, _ or -.');
  }
  if (password.length < 10 || password.length > 128) {
    throw new Error('Password must be 10–128 characters.');
  }
}

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await deriveKey(password, salt, 64, {
    N: SCRYPT_COST,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024,
  });
  return `scrypt$${SCRYPT_COST}$8$1$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const [name, costText, rText, pText, saltText, keyText] = encoded.split('$');
  if (name !== 'scrypt' || !costText || !rText || !pText || !saltText || !keyText) return false;
  const expected = Buffer.from(keyText, 'base64url');
  const actual = await deriveKey(password, Buffer.from(saltText, 'base64url'), expected.length, {
    N: Number(costText),
    r: Number(rText),
    p: Number(pText),
    maxmem: 64 * 1024 * 1024,
  });
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('base64url');
}

function deriveKey(
  password: string,
  salt: Buffer,
  length: number,
  options: { N: number; r: number; p: number; maxmem: number },
): Promise<Buffer> {
  return new Promise((resolveKey, reject) => {
    scryptCallback(password, salt, length, options, (error, key) => {
      if (error) reject(error);
      else resolveKey(key);
    });
  });
}

function rowToProfile(row: UserRow): AccountProfile {
  return {
    id: row.id,
    username: row.username,
    speciesId: row.species_id,
    appearance: JSON.parse(row.appearance_json) as Appearance,
  };
}
