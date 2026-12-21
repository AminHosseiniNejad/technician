/**
 * v0.18 licence issuing, for LogiPulse only. Run on the computer that holds the private key, never on a customer
 * server; the private key never goes into the repository. Relative paths are taken from the folder npm was started in.
 *
 *   npm run licence -- keygen <private-key.pem>
 *       new key pair; prints the public key and key id to add to apps/api/src/licence/keys.ts
 *   npm run licence -- issue <private-key.pem> <out.lic> --customer "Name AB" --type subscription --machines 5
 *       [--features logbook,alarms,lifecycle,live,write,ai] [--site "Plant"] [--id ORDER-123]
 *       [--installation <installation id from the licence page>] [--expires 2027-12-31] [--from 2027-01-01]
 *       [--grace 14] [--notes "..."]
 *       --machines all = every machine of the site (site licence)
 *   npm run licence -- inspect <file.lic>
 *       prints the payload and whether a built-in key signed it
 */
import '../legacyEnv.js'; // first: TECHNICIAN_* settings still work as TAGZON_*
import fs from 'node:fs';
import path from 'node:path';
import { createPrivateKey, generateKeyPairSync, randomUUID } from 'node:crypto';
import { LICENCE_FEATURES, type LicenceFeature, type LicencePayload, type LicenceType } from '@tagzon/api-contract';
import { keyIdOf, rawPublicKeyB64, signLicence, verifyLicence } from './format.js';
import { LICENCE_KEYS } from './keys.js';

const cwd = process.env.INIT_CWD ?? process.cwd();
const resolve = (p: string) => path.resolve(cwd, p);
const [cmd, ...rest] = process.argv.slice(2);

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

function options(args: string[]): { pos: string[]; opt: Record<string, string> } {
  const pos: string[] = [];
  const opt: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith('--')) {
      const v = args[i + 1];
      if (v === undefined || v.startsWith('--')) fail(`${a} needs a value`);
      opt[a.slice(2)] = v;
      i++;
    } else pos.push(a);
  }
  return { pos, opt };
}

const endOfDay = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d}T23:59:59.999Z` : new Date(d).toISOString());

if (cmd === 'keygen') {
  const out = rest[0];
  if (!out) fail('Usage: npm run licence -- keygen <private-key.pem>');
  const file = resolve(out);
  if (fs.existsSync(file)) fail(`${file} exists; refusing to overwrite a key.`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  fs.writeFileSync(file, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
  const raw = rawPublicKeyB64(publicKey);
  console.log(`Private key written to ${file}. Keep it off servers and out of the repository, with a backup.`);
  console.log(`Add to apps/api/src/licence/keys.ts: { id: '${keyIdOf(raw)}', publicKey: '${raw}' }`);
} else if (cmd === 'issue') {
  const { pos, opt } = options(rest);
  const [keyPath, outPath] = pos;
  if (!keyPath || !outPath || !opt.customer || !opt.type || !opt.machines)
    fail('Usage: npm run licence -- issue <private-key.pem> <out.lic> --customer "Name" --type subscription --machines 5 [options]');
  const features = (opt.features ?? '').split(',').map((s) => s.trim()).filter(Boolean) as LicenceFeature[];
  const bad = features.filter((f) => !LICENCE_FEATURES.includes(f));
  if (bad.length) fail(`Unknown features: ${bad.join(', ')} (known: ${LICENCE_FEATURES.join(', ')})`);
  const payload: LicencePayload = {
    id: opt.id ?? randomUUID(),
    type: opt.type as LicenceType,
    customer: opt.customer,
    ...(opt.site ? { site: opt.site } : {}),
    machines: opt.machines === 'all' ? null : Number(opt.machines),
    features,
    ...(opt.installation ? { installationId: opt.installation } : {}),
    issuedAt: new Date().toISOString(),
    ...(opt.from ? { validFrom: new Date(opt.from).toISOString() } : {}),
    ...(opt.expires ? { expiresAt: endOfDay(opt.expires) } : {}),
    ...(opt.grace ? { graceDays: Number(opt.grace) } : {}),
    ...(opt.notes ? { notes: opt.notes } : {}),
  };
  const key = createPrivateKey(fs.readFileSync(resolve(keyPath)));
  let file;
  try {
    file = signLicence(payload, key);
  } catch (e) {
    fail((e as Error).message);
  }
  const out = resolve(outPath);
  if (fs.existsSync(out)) fail(`${out} exists; refusing to overwrite.`);
  fs.writeFileSync(out, `${JSON.stringify(file, null, 2)}\n`);
  const known = LICENCE_KEYS.some((k) => k.id === file.keyId);
  console.log(`Licence ${payload.id} for ${payload.customer} written to ${out} (key ${file.keyId}${known ? '' : ', NOT a built-in key: this version will refuse it'}).`);
  console.log(JSON.stringify(payload, null, 2));
} else if (cmd === 'inspect') {
  const file = rest[0];
  if (!file) fail('Usage: npm run licence -- inspect <file.lic>');
  const text = fs.readFileSync(resolve(file), 'utf8');
  try {
    const p = verifyLicence(text, LICENCE_KEYS.map((k) => k.publicKey));
    console.log('Valid signature from a built-in key.');
    console.log(JSON.stringify(p, null, 2));
  } catch (e) {
    fail((e as Error).message);
  }
} else {
  fail('Usage: npm run licence -- keygen <private-key.pem> | issue <private-key.pem> <out.lic> --customer ... | inspect <file.lic>');
}
