/**
 * Identity for writes (v0.12): where a request comes from (plant network or remote), passkeys / security keys
 * (WebAuthn, user verification required), and the step-up proof for one action: the user's password plus a passkey
 * assertion over a challenge that was issued for exactly that action, once, for two minutes.
 */
import { createHash, randomBytes } from 'node:crypto';
import { BlockList, isIP } from 'node:net';
import type { FastifyRequest } from 'fastify';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import type { StepUp, User, WriteAction, WriteLevel, WriteOrigin } from '@technician/api-contract';
import type { Config } from '../config.js';
import type { Db } from '../db.js';
import { verifyPassword } from '../auth.js';
import { audit } from '../audit.js';
import { HttpError } from '../errors.js';

// ---------------------------------------------------------------- origin

function blockList(cidrs: string[]): BlockList {
  const bl = new BlockList();
  for (const c of cidrs) {
    const [addr, bits] = c.split('/');
    const type = isIP(addr ?? '') === 6 ? 'ipv6' : 'ipv4';
    if (!isIP(addr ?? '')) throw new Error(`not an IP network: ${c}`);
    bl.addSubnet(addr!, Number(bits ?? (type === 'ipv6' ? 128 : 32)), type);
  }
  return bl;
}

const plain = (a: string) => a.replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/, '$1');
const inList = (bl: BlockList, a: string) => {
  const ip = plain(a);
  const t = isIP(ip);
  return t ? bl.check(ip, t === 6 ? 'ipv6' : 'ipv4') : false;
};

/**
 * The client address: the TCP peer, or the last X-Forwarded-For hop when the peer is a configured trusted proxy.
 * Deliberately not req.ip (Fastify trusts every proxy header there).
 */
export function clientAddress(req: FastifyRequest, config: Pick<Config, 'trustedProxies'>): string {
  const peer = req.socket?.remoteAddress ?? '';
  if (config.trustedProxies.length && inList(blockList(config.trustedProxies), peer)) {
    const hops = String(req.headers['x-forwarded-for'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const last = hops[hops.length - 1];
    if (last && isIP(plain(last))) return plain(last);
  }
  return plain(peer);
}

export function originOf(req: FastifyRequest, config: Pick<Config, 'trustedProxies' | 'plantNetworks'>): WriteOrigin {
  return inList(blockList(config.plantNetworks), clientAddress(req, config)) ? 'plant' : 'remote';
}

/** A write level allows acting from this origin. */
export const levelAllows = (level: WriteLevel, origin: WriteOrigin) => level === 'remote' || (level === 'plant' && origin === 'plant');

// ---------------------------------------------------------------- challenges (in memory, single use)

const TTL_MS = 2 * 60_000;
interface Pending {
  challenge: string;
  purpose: 'register' | 'action';
  action?: string;
  expires: number;
}
const pending = new Map<string, Pending>();

const actionId = (a: WriteAction) => createHash('sha256').update(JSON.stringify(a)).digest('hex');

function remember(userId: string, p: Omit<Pending, 'expires'>) {
  const now = Date.now();
  for (const [k, v] of pending) if (v.expires < now) pending.delete(k);
  pending.set(`${userId}:${p.purpose}`, { ...p, expires: now + TTL_MS });
}

function take(userId: string, purpose: Pending['purpose']): Pending | undefined {
  const k = `${userId}:${purpose}`;
  const p = pending.get(k);
  pending.delete(k); // single use, also when it fails
  return p && p.expires >= Date.now() ? p : undefined;
}

// ---------------------------------------------------------------- passkeys

interface PasskeyRow {
  id: string;
  user_id: string;
  public_key: Buffer | Uint8Array;
  counter: string | number;
  transports: AuthenticatorTransport[] | string;
  name: string;
}

const transportsOf = (r: PasskeyRow): AuthenticatorTransport[] => (typeof r.transports === 'string' ? JSON.parse(r.transports) : r.transports) ?? [];

async function userRow(db: Db, userId: string) {
  const { rows } = await db.query<{ password_hash: string; auth_source: string; disabled: boolean; write_level: WriteLevel }>(
    'SELECT password_hash, auth_source, disabled, write_level FROM users WHERE id = $1',
    [userId],
  );
  return rows[0];
}

export async function passkeysOf(db: Db, userId: string): Promise<PasskeyRow[]> {
  return (await db.query<PasskeyRow>('SELECT * FROM passkeys WHERE user_id = $1 ORDER BY created_at', [userId])).rows;
}

export async function registrationOptions(db: Db, config: Config, user: User) {
  const existing = await passkeysOf(db, user.id);
  const options = await generateRegistrationOptions({
    rpName: 'Technician',
    rpID: config.webauthnRpId,
    userName: user.username,
    userDisplayName: user.displayName,
    userID: new TextEncoder().encode(user.id),
    attestationType: 'none',
    excludeCredentials: existing.map((c) => ({ id: c.id, transports: transportsOf(c) })),
    authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
  });
  remember(user.id, { challenge: options.challenge, purpose: 'register' });
  return options;
}

/** Adding a passkey needs the password too: a stolen session alone must not be able to add its own key. */
export async function registerPasskey(db: Db, config: Config, user: User, body: { name?: unknown; password?: unknown; response?: unknown }) {
  const row = await userRow(db, user.id);
  if (!row || row.disabled) throw new HttpError(403, 'forbidden', 'User disabled');
  if (row.auth_source !== 'local') throw new HttpError(409, 'conflict', 'Passkeys for writing need a local user with a password');
  const p = take(user.id, 'register'); // spent by every attempt, also a wrong password
  if (typeof body.password !== 'string' || !(await verifyPassword(body.password, row.password_hash))) {
    await failure(db, user, 'passkey registration: wrong password');
    throw new HttpError(403, 'forbidden', 'Password, passkey or challenge not accepted');
  }
  if (!p) throw new HttpError(400, 'bad-request', 'The registration has expired; start again');
  const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 80) : 'Passkey';
  let v;
  try {
    v = await verifyRegistrationResponse({
      response: body.response as RegistrationResponseJSON,
      expectedChallenge: p.challenge,
      expectedOrigin: config.webauthnOrigins,
      expectedRPID: config.webauthnRpId,
      requireUserVerification: true,
    });
  } catch (e) {
    throw new HttpError(400, 'bad-request', `Passkey not accepted: ${(e as Error).message}`);
  }
  if (!v.verified || !v.registrationInfo) throw new HttpError(400, 'bad-request', 'Passkey not accepted');
  const c = v.registrationInfo.credential;
  await db.query('INSERT INTO passkeys (id, user_id, public_key, counter, transports, name) VALUES ($1,$2,$3,$4,$5,$6)', [
    c.id,
    user.id,
    Buffer.from(c.publicKey),
    c.counter,
    JSON.stringify(c.transports ?? []),
    name,
  ]);
  await audit(db, user, 'passkey.add', 'user', user.id, `Added passkey "${name}"`, { credentialId: c.id });
  return { id: c.id, name };
}

// ---------------------------------------------------------------- step-up for one action

/** Failed proofs per user (password or passkey), to slow down guessing: 5 in 15 minutes lock writes for 15 minutes. */
const failures = new Map<string, number[]>();
const LOCK_WINDOW = 15 * 60_000;
const recentFailures = (userId: string) => (failures.get(userId) ?? []).filter((t) => t > Date.now() - LOCK_WINDOW);

async function failure(db: Db, user: User, why: string) {
  failures.set(user.id, [...recentFailures(user.id), Date.now()]);
  await audit(db, user, 'write.identity-failed', 'user', user.id, `Identity check failed: ${why}`, {});
}

export async function actionOptions(db: Db, config: Config, user: User, action: WriteAction) {
  const keys = await passkeysOf(db, user.id);
  if (!keys.length) throw new HttpError(409, 'conflict', 'Register a passkey or security key first (Settings)');
  const options = await generateAuthenticationOptions({
    rpID: config.webauthnRpId,
    allowCredentials: keys.map((k) => ({ id: k.id, transports: transportsOf(k) })),
    userVerification: 'required',
    challenge: randomBytes(32),
  });
  remember(user.id, { challenge: options.challenge, purpose: 'action', action: actionId(action) });
  return options;
}

/**
 * Proof for exactly this action: the password, and a passkey assertion with user verification over the challenge
 * issued for it. Throws 403 (and audit-logs) on any mismatch; the challenge is spent either way.
 */
export async function verifyStepUp(db: Db, config: Config, user: User, action: WriteAction, stepUp: StepUp | undefined): Promise<void> {
  if (recentFailures(user.id).length >= 5) throw new HttpError(429, 'locked', 'Too many failed identity checks: writing is locked for 15 minutes');
  const p = take(user.id, 'action');
  const row = await userRow(db, user.id);
  if (!row || row.disabled || row.auth_source !== 'local') throw new HttpError(403, 'forbidden', 'Writing needs a local user with a password');
  const fail = async (why: string): Promise<never> => {
    await failure(db, user, why);
    throw new HttpError(403, 'forbidden', 'Password, passkey or challenge not accepted');
  };
  if (!stepUp || typeof stepUp.password !== 'string' || !(await verifyPassword(stepUp.password, row.password_hash))) return fail('wrong password');
  if (!p || p.action !== actionId(action)) return fail('no valid challenge for this action');
  const response = stepUp.assertion as AuthenticationResponseJSON | undefined;
  const key = (await passkeysOf(db, user.id)).find((k) => k.id === response?.id);
  if (!response || !key) return fail('unknown passkey');
  let v;
  try {
    v = await verifyAuthenticationResponse({
      response,
      expectedChallenge: p.challenge,
      expectedOrigin: config.webauthnOrigins,
      expectedRPID: config.webauthnRpId,
      credential: { id: key.id, publicKey: new Uint8Array(key.public_key), counter: Number(key.counter), transports: transportsOf(key) },
      requireUserVerification: true,
    });
  } catch (e) {
    return fail(`passkey assertion rejected (${(e as Error).message})`);
  }
  if (!v.verified) return fail('passkey assertion not verified');
  await db.query('UPDATE passkeys SET counter = $2, last_used_at = now() WHERE id = $1', [key.id, v.authenticationInfo.newCounter]);
  failures.delete(user.id);
}

export async function writeLevelOf(db: Db, userId: string): Promise<WriteLevel> {
  return (await userRow(db, userId))?.write_level ?? 'none';
}
