/**
 * Lifecycle feed bundle signing (Ed25519). Run on the machine that holds the private key,
 * never on the server; keys never go into the repository.
 *
 *   npm run feed:keygen -- <private-key.pem>          new keypair; prints the public key for TAGZON_FEED_KEYS
 *   npm run feed:sign -- <bundle.json> <private-key.pem>   writes <bundle.json>.sig (base64 signature)
 *
 * Relative paths are taken from the folder npm was started in.
 */
import './legacyEnv.js'; // first: TECHNICIAN_* settings still work as TAGZON_*
import fs from 'node:fs';
import path from 'node:path';
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { keyIdOf, rawPublicKey } from './lifecycle/feed.js';

const cwd = process.env.INIT_CWD ?? process.cwd();
const resolve = (p: string) => path.resolve(cwd, p);
const [cmd, ...args] = process.argv.slice(2);

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

if (cmd === 'keygen') {
  const out = args[0];
  if (!out) fail('Usage: npm run feed:keygen -- <private-key.pem>');
  const file = resolve(out);
  if (fs.existsSync(file)) fail(`${file} exists; refusing to overwrite a key.`);
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  fs.writeFileSync(file, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
  const raw = rawPublicKey(publicKey);
  console.log(`Private key written to ${file} (keep it off the server and out of the repository).`);
  console.log(`Key id: ${keyIdOf(raw)}`);
  console.log('Public key (add to TAGZON_FEED_KEYS):');
  console.log(raw.toString('base64'));
} else if (cmd === 'sign') {
  const [bundlePath, keyPath] = args;
  if (!bundlePath || !keyPath) fail('Usage: npm run feed:sign -- <bundle.json> <private-key.pem>');
  const data = fs.readFileSync(resolve(bundlePath));
  try {
    const b = JSON.parse(data.toString('utf8')) as { format?: string; version?: string };
    if ((b.format !== 'tagzon-feed/1' && b.format !== 'technician-feed/1') || !b.version) fail('Not a feed bundle: format "tagzon-feed/1" and version are required.');
  } catch (e) {
    fail(`The bundle is not valid JSON: ${(e as Error).message}`);
  }
  const key = createPrivateKey(fs.readFileSync(resolve(keyPath)));
  if (key.asymmetricKeyType !== 'ed25519') fail('The key is not an Ed25519 private key.');
  const sig = sign(null, data, key).toString('base64');
  const out = `${resolve(bundlePath)}.sig`;
  fs.writeFileSync(out, `${sig}\n`);
  console.log(`Signature written to ${out} (key id ${keyIdOf(rawPublicKey(createPublicKey(key)))}).`);
} else {
  fail('Usage: feedSign.ts keygen <private-key.pem> | sign <bundle.json> <private-key.pem>');
}
