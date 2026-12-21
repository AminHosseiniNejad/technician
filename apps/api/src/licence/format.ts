/**
 * v0.18 licence file format: signing (tools side, tools/licence) and checking (server side). Pure functions.
 *
 * { "format": "tagzon-licence/1", "keyId", "payload": "<JSON text>", "signature": "<base64 Ed25519 over payload>" }
 * Signing the payload text itself (not a re-serialised object) means no canonical-JSON rules are needed.
 */
import { createHash, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';
import { LICENCE_FEATURES, type LicenceFeature, type LicenceFile, type LicencePayload, type LicenceType } from '@tagzon/api-contract';

export const LICENCE_FORMAT = 'tagzon-licence/1';
/** v0.21: licences issued before the rename (format "technician-licence/1") stay valid; new ones use LICENCE_FORMAT. */
export const LEGACY_LICENCE_FORMAT = 'technician-licence/1';
const TYPES: readonly LicenceType[] = ['free', 'subscription', 'site', 'migration', 'oem', 'pilot', 'internal'];
const SPKI_ED25519_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export const rawPublicKeyB64 = (k: KeyObject) => (k.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64');
export const keyIdOf = (rawB64: string) => createHash('sha256').update(Buffer.from(rawB64, 'base64')).digest('hex').slice(0, 8);
const publicKeyOf = (rawB64: string) => createPublicKey({ key: Buffer.concat([SPKI_ED25519_PREFIX, Buffer.from(rawB64, 'base64')]), format: 'der', type: 'spki' });

const isDate = (s: unknown) => typeof s === 'string' && Number.isFinite(Date.parse(s));

/** Why a payload is not a valid licence, or undefined. */
export function payloadProblem(p: unknown): string | undefined {
  const l = p as Partial<LicencePayload> | null;
  if (!l || typeof l !== 'object') return 'the payload is not an object';
  if (typeof l.id !== 'string' || !l.id.trim()) return 'id is missing';
  if (!TYPES.includes(l.type as LicenceType)) return `type must be one of ${TYPES.join(', ')}`;
  if (typeof l.customer !== 'string' || !l.customer.trim()) return 'customer is missing';
  if (!(l.machines === null || (Number.isInteger(l.machines) && (l.machines as number) >= 1))) return 'machines must be a whole number of at least 1, or null';
  if (!Array.isArray(l.features) || l.features.some((f) => !LICENCE_FEATURES.includes(f as LicenceFeature))) return `features must be some of ${LICENCE_FEATURES.join(', ')}`;
  if (!isDate(l.issuedAt)) return 'issuedAt is missing';
  if (l.validFrom !== undefined && !isDate(l.validFrom)) return 'validFrom is not a date';
  if (l.expiresAt !== undefined && !isDate(l.expiresAt)) return 'expiresAt is not a date';
  if (l.graceDays !== undefined && !(Number.isInteger(l.graceDays) && l.graceDays >= 0 && l.graceDays <= 90)) return 'graceDays must be 0..90';
  if (l.installationId !== undefined && (typeof l.installationId !== 'string' || !l.installationId)) return 'installationId is not a text';
  return undefined;
}

/** Sign a payload with a PKCS#8 Ed25519 private key. */
export function signLicence(payload: LicencePayload, privateKey: KeyObject): LicenceFile {
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('The key is not an Ed25519 private key');
  const problem = payloadProblem(payload);
  if (problem) throw new Error(`Not a valid licence: ${problem}`);
  const text = JSON.stringify(payload);
  return {
    format: LICENCE_FORMAT,
    keyId: keyIdOf(rawPublicKeyB64(createPublicKey(privateKey))),
    payload: text,
    signature: sign(null, Buffer.from(text, 'utf8'), privateKey).toString('base64'),
  };
}

/**
 * Check a licence file's text against trusted raw public keys (base64). Returns the payload, or throws an Error
 * whose message says why (shown to the admin who installs it).
 */
export function verifyLicence(text: string, trustedKeys: readonly string[]): LicencePayload {
  let f: Partial<LicenceFile>;
  try {
    f = JSON.parse(text) as Partial<LicenceFile>;
  } catch {
    throw new Error('This is not a licence file (not JSON)');
  }
  if ((f?.format !== LICENCE_FORMAT && f?.format !== LEGACY_LICENCE_FORMAT) || typeof f.payload !== 'string' || typeof f.signature !== 'string') throw new Error('This is not a licence file');
  const key = trustedKeys.find((k) => keyIdOf(k) === f.keyId);
  if (!key) throw new Error('The licence is signed with a key this version does not know');
  if (!verify(null, Buffer.from(f.payload, 'utf8'), publicKeyOf(key), Buffer.from(f.signature, 'base64'))) throw new Error('The licence signature is not valid (the file was changed or damaged)');
  const payload = JSON.parse(f.payload) as LicencePayload;
  const problem = payloadProblem(payload);
  if (problem) throw new Error(`The licence is not valid: ${problem}`);
  return payload;
}
