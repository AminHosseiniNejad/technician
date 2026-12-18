/** Signed offline update bundles: a valid bundle verifies; tampering, unknown keys and extra files are refused. */
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { publicKeyToB64, signManifest, verifyBundle, writeManifest } from '../bundle.js';

describe('update bundle', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tech-bundle-'));
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pem = privateKey.export({ format: 'pem', type: 'pkcs8' }) as string;
  const pub = publicKeyToB64(publicKey);
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('verifies a signed bundle and refuses tampering, foreign keys and unlisted files', async () => {
    fs.mkdirSync(path.join(dir, 'images'));
    fs.writeFileSync(path.join(dir, 'images/app.tar'), Buffer.alloc(100_000, 7));
    await writeManifest(dir, '0.9.0');
    signManifest(dir, pem);
    expect((await verifyBundle(dir, [pub])).version).toBe('0.9.0');

    const other = publicKeyToB64(generateKeyPairSync('ed25519').publicKey);
    await expect(verifyBundle(dir, [other])).rejects.toThrow(/Signature/);
    expect((await verifyBundle(dir, [other, pub])).version).toBe('0.9.0'); // any configured key may sign (rotation)

    const tar = path.join(dir, 'images/app.tar');
    const orig = fs.readFileSync(tar);
    const bad = Buffer.from(orig);
    bad[500] = 8;
    fs.writeFileSync(tar, bad);
    await expect(verifyBundle(dir, [pub])).rejects.toThrow(/Hash of images\/app.tar/);
    fs.writeFileSync(tar, orig);

    fs.writeFileSync(path.join(dir, 'images/extra.sh'), 'echo hi');
    await expect(verifyBundle(dir, [pub])).rejects.toThrow(/not in the manifest/);
    fs.rmSync(path.join(dir, 'images/extra.sh'));

    const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ ...m, version: '9.9.9' }, null, 2) + '\n');
    await expect(verifyBundle(dir, [pub])).rejects.toThrow(/Signature/);
  });
});
