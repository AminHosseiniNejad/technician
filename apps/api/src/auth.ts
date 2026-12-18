import { createHash, randomBytes, randomUUID, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Role, User } from '@technician/api-contract';
import type { Db } from './db.js';
import { HttpError } from './errors.js';

/**
 * Base-product login: local users with scrypt password hashes and server-side
 * sessions (only a hash of the token is stored). v0.9 adds OIDC single sign-on next to it (oidc.ts);
 * routes only depend on request.user and the role guards below.
 */
const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const SESSION_COOKIE = 'tsid';

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 32, SCRYPT);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, saltB64, keyB64] = stored.split('$');
  if (alg !== 'scrypt' || !saltB64 || !keyB64) return false;
  const expected = Buffer.from(keyB64, 'base64');
  const key = await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length, SCRYPT);
  return timingSafeEqual(key, expected);
}

export const tokenHash = (t: string) => createHash('sha256').update(t).digest('hex');

interface UserRow {
  id: string;
  username: string;
  display_name: string;
  role: Role;
  locale: 'sv' | 'en';
  password_hash: string;
  disabled: boolean;
}
export const toUser = (r: Pick<UserRow, 'id' | 'username' | 'display_name' | 'role' | 'locale'>): User => ({ id: r.id, username: r.username, displayName: r.display_name, role: r.role, locale: r.locale });

export async function createUser(db: Db, u: { username: string; displayName: string; role: Role; password: string; locale?: 'sv' | 'en' }): Promise<User> {
  const id = randomUUID();
  await db.query('INSERT INTO users (id, username, display_name, role, locale, password_hash) VALUES ($1,$2,$3,$4,$5,$6)', [
    id,
    u.username,
    u.displayName,
    u.role,
    u.locale ?? 'sv',
    await hashPassword(u.password),
  ]);
  return { id, username: u.username, displayName: u.displayName, role: u.role, locale: u.locale ?? 'sv' };
}

/** Dummy hash so unknown usernames take as long as wrong passwords. */
let dummyHash: string | undefined;

export async function login(db: Db, username: string, password: string, sessionHours: number): Promise<{ user: User; token: string } | undefined> {
  const { rows } = await db.query<UserRow>('SELECT * FROM users WHERE lower(username) = lower($1)', [username]);
  const row = rows[0];
  dummyHash ??= await hashPassword('dummy-password');
  const ok = await verifyPassword(password, row?.password_hash ?? dummyHash);
  if (!row || !ok || row.disabled) return undefined;
  return { user: toUser(row), token: await createSession(db, row.id, sessionHours) };
}

/** New server-side session; returns the cookie token (only its hash is stored). */
export async function createSession(db: Db, userId: string, sessionHours: number): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(hours => $3))", [tokenHash(token), userId, sessionHours]);
  return token;
}

export async function logout(db: Db, token: string): Promise<void> {
  await db.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash(token)]);
}

export async function userForToken(db: Db, token: string): Promise<User | undefined> {
  const { rows } = await db.query<UserRow>(
    'SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > now() AND NOT u.disabled',
    [tokenHash(token)],
  );
  return rows[0] && toUser(rows[0]);
}

declare module 'fastify' {
  interface FastifyRequest {
    user?: User;
  }
}

export function requireUser(req: FastifyRequest): User {
  if (!req.user) throw new HttpError(401, 'unauthorized', 'Login required');
  return req.user;
}

export function requireAdmin(req: FastifyRequest): User {
  const u = requireUser(req);
  if (u.role !== 'admin') throw new HttpError(403, 'forbidden', 'Admin role required');
  return u;
}

export function setSessionCookie(reply: FastifyReply, token: string, secure: boolean, hours: number): void {
  reply.setCookie(SESSION_COOKIE, token, { path: '/', httpOnly: true, sameSite: 'lax', secure, maxAge: hours * 3600 });
}
