/**
 * S-Harden: signed offline update bundles for the on-prem stack (air-gapped sites included).
 *
 * A bundle is a folder:
 *   manifest.json   { format: "tagzon-update/1", version, createdAt, files: [{ path, sha256, bytes }], notes? }
 *   manifest.sig    base64 Ed25519 signature over the exact bytes of manifest.json
 *   images/*.tar    `docker save` output of the app image (and anything else listed in files)
 *
 * deploy/update.sh verifies a bundle with this tool before loading anything, keeps the running version for
 * rollback (deploy/rollback.sh) and rolls back by itself when the new version does not become healthy.
 * Keys use the same format as lifecycle feed keys: raw 32-byte Ed25519 public keys in base64.
 *
 *   npx tsx tools/release/bundle.ts manifest <dir> <version>        write manifest.json for the files in <dir>
 *   npx tsx tools/release/bundle.ts sign <dir> <private-key.pem>     write manifest.sig (PKCS#8 PEM Ed25519 key)
 *   npx tsx tools/release/bundle.ts verify <dir> <pubkey-b64>[,...]  exit 0 and print the version when valid
 *   npx tsx tools/release/bundle.ts keygen <private-key.pem>         new key pair; prints the public key (base64)
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto';
import { createReadStream, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const FORMAT = 'tagzon-update/1';
/** v0.21: bundles made before the rename to Tagzon; still verified and installed. */
export const LEGACY_FORMAT = 'technician-update/1';

export interface Manifest {
  format: typeof FORMAT | typeof LEGACY_FORMAT;
  version: string;
  createdAt: string;
  files: { path: string; sha256: string; bytes: number }[];
  notes?: string;
}

const SPKI_ED25519_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
export const publicKeyFromB64 = (b64: string): KeyObject => {
  const raw = Buffer.from(b64, 'base64');
  if (raw.length !== 32) throw new Error(`"${b64}" is not a base64 32-byte Ed25519 public key`);
  return createPublicKey({ key: Buffer.concat([SPKI_ED25519_PREFIX, raw]), format: 'der', type: 'spki' });
};
export const publicKeyToB64 = (k: KeyObject) => (k.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64');

function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(file)
      .on('data', (c) => h.update(c))
      .on('end', () => resolve(h.digest('hex')))
      .on('error', reject);
  });
}

function listFiles(dir: string, base = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return listFiles(p, base);
    const rel = path.relative(base, p).split(path.sep).join('/');
    return rel === 'manifest.json' || rel === 'manifest.sig' ? [] : [rel];
  });
}

export async function writeManifest(dir: string, version: string, notes?: string): Promise<Manifest> {
  if (!/^[0-9A-Za-z][0-9A-Za-z.\-+]{0,63}$/.test(version)) throw new Error('version: letters, digits, . - + only');
  const files = [];
  for (const rel of listFiles(dir).sort()) {
    const full = path.join(dir, rel);
    files.push({ path: rel, sha256: await sha256File(full), bytes: statSync(full).size });
  }
  const m: Manifest = { format: FORMAT, version, createdAt: new Date().toISOString(), files, ...(notes ? { notes } : {}) };
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(m, null, 2) + '\n');
  return m;
}

export function signManifest(dir: string, privateKeyPem: string): string {
  const sig = sign(null, readFileSync(path.join(dir, 'manifest.json')), createPrivateKey(privateKeyPem)).toString('base64');
  writeFileSync(path.join(dir, 'manifest.sig'), sig + '\n');
  return sig;
}

/** Signature by one of the keys, then every listed file present with its size and hash, and nothing unlisted. */
export async function verifyBundle(dir: string, keysB64: string[]): Promise<Manifest> {
  const mPath = path.join(dir, 'manifest.json');
  const sPath = path.join(dir, 'manifest.sig');
  if (!existsSync(mPath) || !existsSync(sPath)) throw new Error('manifest.json or manifest.sig missing');
  const bytes = readFileSync(mPath);
  const sig = Buffer.from(readFileSync(sPath, 'utf8').trim(), 'base64');
  if (!keysB64.length) throw new Error('No update keys configured');
  if (!keysB64.some((k) => verify(null, bytes, publicKeyFromB64(k), sig))) throw new Error('Signature does not match any configured update key');
  const m = JSON.parse(bytes.toString('utf8')) as Manifest;
  if (m.format !== FORMAT && m.format !== LEGACY_FORMAT) throw new Error(`Unknown bundle format ${m.format}`);
  const listed = new Set(m.files.map((f) => f.path));
  for (const f of m.files) {
    if (f.path.includes('..') || path.isAbsolute(f.path)) throw new Error(`Bad path ${f.path}`);
    const full = path.join(dir, f.path);
    if (!existsSync(full)) throw new Error(`Missing ${f.path}`);
    if (statSync(full).size !== f.bytes) throw new Error(`Size of ${f.path} differs from the manifest`);
    if ((await sha256File(full)) !== f.sha256) throw new Error(`Hash of ${f.path} differs from the manifest`);
  }
  const extra = listFiles(dir).filter((p) => !listed.has(p));
  if (extra.length) throw new Error(`Files not in the manifest: ${extra.join(', ')}`);
  return m;
}

async function cli(argv: string[]) {
  const [cmd, a, b] = argv;
  if (cmd === 'keygen' && a) {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    writeFileSync(a, privateKey.export({ format: 'pem', type: 'pkcs8' }) as string, { mode: 0o600 });
    console.log(publicKeyToB64(publicKey));
  } else if (cmd === 'manifest' && a && b) {
    const m = await writeManifest(a, b);
    console.log(`manifest for ${m.version}: ${m.files.length} file(s)`);
  } else if (cmd === 'sign' && a && b) {
    signManifest(a, readFileSync(b, 'utf8'));
    console.log('signed');
  } else if (cmd === 'verify' && a && b) {
    const m = await verifyBundle(a, b.split(',').map((k) => k.trim()).filter(Boolean));
    console.log(m.version);
  } else {
    console.error('usage: bundle.ts keygen <key.pem> | manifest <dir> <version> | sign <dir> <key.pem> | verify <dir> <pubkeys>');
    process.exit(2);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  cli(process.argv.slice(2)).catch((e) => {
    console.error(`bundle: ${(e as Error).message}`);
    process.exit(1);
  });
}
