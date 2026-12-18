import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { UploadToken, UploadTokenCreated, User } from '@technician/api-contract';
import type { Db } from './db.js';
import { badRequest, HttpError, notFound } from './errors.js';
import { isUuid } from './repo.js';
import { sameHash } from './online/service.js';

/**
 * Upload tokens (sync contract, part 1): a token can do exactly one thing, upload program versions for one machine
 * (POST /api/machines/:machineId/versions with `Authorization: Bearer <token>`). Only a SHA-256 of the token is
 * stored. Format: "tup_<token id, 32 hex>_<43 characters base64url>": the id selects the row, the hash is compared
 * in constant time (same pattern as the R3 gateway token).
 */
export const TOKEN_PATTERN = /^tup_([0-9a-f]{32})_([A-Za-z0-9_-]{43})$/;
export const uploadTokenHash = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex');

interface TokenRow {
  id: string;
  machine_id: string;
  name: string;
  token_hash: string;
  created_by_name: string;
  created_at: unknown;
  last_used_at: unknown;
  revoked_at: unknown;
}

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : new Date(String(d)).toISOString());

export function toUploadToken(r: TokenRow): UploadToken {
  const t: UploadToken = { id: r.id, machineId: r.machine_id, name: r.name, createdByName: r.created_by_name, createdAt: iso(r.created_at) };
  if (r.last_used_at) t.lastUsedAt = iso(r.last_used_at);
  if (r.revoked_at) t.revokedAt = iso(r.revoked_at);
  return t;
}

export function cleanTokenName(raw: unknown): string {
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (!name || name.length > 100) throw badRequest('name is required (max 100 characters)');
  return name;
}

export async function createUploadToken(db: Db, machineId: string, name: string, user: User): Promise<UploadTokenCreated> {
  const id = randomUUID();
  const token = `tup_${id.replace(/-/g, '')}_${randomBytes(32).toString('base64url')}`;
  const { rows } = await db.query<TokenRow>(
    `INSERT INTO upload_tokens (id, machine_id, name, token_hash, created_by, created_by_name) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [id, machineId, name, uploadTokenHash(token), user.id, user.displayName],
  );
  return { ...toUploadToken(rows[0]!), token };
}

export async function listUploadTokens(db: Db, machineId: string): Promise<UploadToken[]> {
  const { rows } = await db.query<TokenRow>('SELECT * FROM upload_tokens WHERE machine_id = $1 ORDER BY created_at, id', [machineId]);
  return rows.map(toUploadToken);
}

export async function getUploadToken(db: Db, id: string): Promise<UploadToken> {
  if (!isUuid(id)) throw notFound('Upload token');
  const { rows } = await db.query<TokenRow>('SELECT * FROM upload_tokens WHERE id = $1', [id]);
  if (!rows[0]) throw notFound('Upload token');
  return toUploadToken(rows[0]);
}

/**
 * The token presented as `Authorization: Bearer ...`, checked for one machine.
 * 401 for a missing, unknown or revoked token; 403 for a valid token of another machine.
 */
export async function authenticateUploadToken(db: Db, authorization: string | undefined, machineId: string): Promise<UploadToken> {
  const m = /^Bearer\s+(\S+)$/i.exec(authorization ?? '');
  const presented = m?.[1] ?? '';
  const parts = TOKEN_PATTERN.exec(presented);
  const id = parts ? `${parts[1]!.slice(0, 8)}-${parts[1]!.slice(8, 12)}-${parts[1]!.slice(12, 16)}-${parts[1]!.slice(16, 20)}-${parts[1]!.slice(20)}` : undefined;
  const row = id && isUuid(id) ? (await db.query<TokenRow>('SELECT * FROM upload_tokens WHERE id = $1', [id])).rows[0] : undefined;
  const ok = sameHash(uploadTokenHash(presented), row?.token_hash ?? '0'.repeat(64)) && !!row;
  if (!ok || !row || row.revoked_at) throw new HttpError(401, 'unauthorized', 'Upload token rejected');
  if (row.machine_id !== machineId) throw new HttpError(403, 'forbidden', 'This upload token belongs to another machine');
  await db.query('UPDATE upload_tokens SET last_used_at = now() WHERE id = $1', [row.id]);
  return toUploadToken(row);
}
