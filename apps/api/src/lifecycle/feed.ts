import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import type { CatalogueRecord, FeedBundle, FeedStatus } from '@tagzon/api-contract';
import type { Db } from '../db.js';
import { HttpError } from '../errors.js';
import { BUILT_IN_CATALOGUE, cleanRecord } from './catalogue.js';
import { readAdvisory, type AdvisoryInfo } from './csaf.js';

/**
 * Signed lifecycle feed bundles (catalogue records + CSAF advisories).
 * Ed25519 over the exact bundle bytes; trusted keys come from TAGZON_FEED_KEYS.
 */

/** DER prefix of an Ed25519 SubjectPublicKeyInfo; the raw 32-byte key follows. */
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export function publicKeyFromRaw(raw: Buffer): KeyObject {
  if (raw.length !== 32) throw new Error('Ed25519 public key must be 32 bytes');
  return createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: 'der', type: 'spki' });
}

export function rawPublicKey(key: KeyObject): Buffer {
  const der = key.export({ format: 'der', type: 'spki' });
  return Buffer.from(der.subarray(der.length - 32));
}

/** First 8 hex characters of sha256(raw public key). */
export const keyIdOf = (raw: Buffer) => createHash('sha256').update(raw).digest('hex').slice(0, 8);

/** The id of the configured key that signed `data`, or undefined. */
export function verifyBundle(data: Buffer, signatureB64: string, keysB64: string[]): string | undefined {
  const sig = Buffer.from(signatureB64.trim(), 'base64');
  if (sig.length !== 64) return undefined;
  for (const k of keysB64) {
    const raw = Buffer.from(k, 'base64');
    try {
      if (verify(null, data, publicKeyFromRaw(raw), sig)) return keyIdOf(raw);
    } catch {
      /* malformed key: try the next */
    }
  }
  return undefined;
}

export interface ParsedBundle {
  bundle: FeedBundle;
  catalogue: CatalogueRecord[];
}

export function parseBundle(text: string): ParsedBundle {
  let b: Partial<FeedBundle>;
  try {
    b = JSON.parse(text) as Partial<FeedBundle>;
  } catch {
    throw new HttpError(400, 'bad-request', 'The bundle is not valid JSON');
  }
  // v0.21: "technician-feed/1" = a bundle signed before the rename to Tagzon
  if (!b || (b.format !== 'tagzon-feed/1' && b.format !== 'technician-feed/1')) throw new HttpError(400, 'bad-request', 'format must be "tagzon-feed/1"');
  if (typeof b.version !== 'string' || !b.version.trim() || b.version.length > 64) throw new HttpError(400, 'bad-request', 'version is required');
  if (typeof b.createdAt !== 'string' || Number.isNaN(Date.parse(b.createdAt))) throw new HttpError(400, 'bad-request', 'createdAt must be an ISO date');
  if (!Array.isArray(b.catalogue) || !Array.isArray(b.advisories)) throw new HttpError(400, 'bad-request', 'catalogue and advisories must be lists');
  let catalogue: CatalogueRecord[];
  try {
    catalogue = b.catalogue.map(cleanRecord);
  } catch (e) {
    throw new HttpError(400, 'bad-request', (e as Error).message);
  }
  b.advisories.forEach((a, i) => {
    if (!readAdvisory(a)) throw new HttpError(400, 'bad-request', `advisories[${i}]: not a CSAF document (document.tracking.id missing)`);
  });
  return { bundle: b as FeedBundle, catalogue };
}

interface FeedRow {
  version: string;
  created_at: string;
  uploaded_at: unknown;
  key_id: string;
  bundle_text: string;
  records: number;
  advisories: number;
}

export interface LoadedFeed {
  status: FeedStatus;
  /** Feed records first (they win over built-in ones of the same specificity). */
  records: CatalogueRecord[];
  advisories: AdvisoryInfo[];
}

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : new Date(String(d)).toISOString());

/** Parsed current feed, cached by the hash of its text (bundles are immutable). */
let cache: { version: string; records: CatalogueRecord[]; advisories: AdvisoryInfo[] } | undefined;

export async function currentFeedRow(db: Db): Promise<FeedRow | undefined> {
  const { rows } = await db.query<FeedRow>('SELECT * FROM lifecycle_feeds ORDER BY uploaded_at DESC, version DESC LIMIT 1');
  return rows[0];
}

export async function loadFeed(db: Db): Promise<LoadedFeed> {
  const row = await currentFeedRow(db);
  if (!row) return { status: { builtInRecords: BUILT_IN_CATALOGUE.length, advisories: 0 }, records: BUILT_IN_CATALOGUE, advisories: [] };
  const cacheKey = createHash('sha256').update(row.bundle_text).digest('hex');
  if (cache?.version !== cacheKey) {
    const parsed = parseBundle(row.bundle_text);
    cache = { version: cacheKey, records: parsed.catalogue, advisories: parsed.bundle.advisories.map(readAdvisory).filter((a): a is AdvisoryInfo => !!a) };
  }
  return {
    status: {
      builtInRecords: BUILT_IN_CATALOGUE.length,
      bundle: { version: row.version, createdAt: row.created_at, uploadedAt: iso(row.uploaded_at), records: Number(row.records), advisories: Number(row.advisories), keyId: row.key_id },
      advisories: cache.advisories.length,
    },
    records: [...cache.records, ...BUILT_IN_CATALOGUE],
    advisories: cache.advisories,
  };
}
