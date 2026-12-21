/**
 * v0.21 rename Technician -> Tagzon: what was written under the old name keeps working. Settings TECHNICIAN_*,
 * licence files "technician-licence/1", update bundles "technician-update/1", feed bundles "technician-feed/1"
 * (tested in r1), the PLC block "Technician_Checksum", and HMI device files "TechnicianHmiDevice" (the
 * conveyor-pump-line fixture keeps that root on purpose; the HMI tests parse it).
 */
import { generateKeyPairSync } from 'node:crypto';
import type { LicencePayload, NodeMapping } from '@tagzon/api-contract';
import { describe, expect, it } from 'vitest';
import { applyLegacyEnv } from '../src/legacyEnv.js';
import { LEGACY_LICENCE_FORMAT, LICENCE_FORMAT, rawPublicKeyB64, signLicence, verifyLicence } from '../src/licence/format.js';
import { CHECKSUM_DB, checksumDbIn, checksumKeysIn, checksumNodes, LEGACY_CHECKSUM_DB } from '../src/programSync.js';
import { LEGACY_FORMAT } from '../../../tools/release/bundle.js';

describe('legacy settings TECHNICIAN_*', () => {
  it('fill the TAGZON_* setting of the same name, and the new name wins', () => {
    const env: NodeJS.ProcessEnv = { TECHNICIAN_AI_MODEL: 'old', TECHNICIAN_CLAMD: 'clamav:3310', TAGZON_AI_MODEL: 'new', OTHER: 'x' };
    expect(applyLegacyEnv(env)).toEqual(['TAGZON_CLAMD']);
    expect(env).toMatchObject({ TAGZON_AI_MODEL: 'new', TAGZON_CLAMD: 'clamav:3310', OTHER: 'x' });
  });
});

describe('licence files issued before the rename', () => {
  it('are accepted with the old format; new ones carry the new format', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const payload: LicencePayload = { id: 'L-1', type: 'internal', customer: 'Test AB', machines: null, features: ['live'], issuedAt: new Date().toISOString() };
    const file = signLicence(payload, privateKey);
    expect(file.format).toBe(LICENCE_FORMAT);
    // the format is outside the signed payload: an old file differs only in that field
    const old = JSON.stringify({ ...file, format: LEGACY_LICENCE_FORMAT });
    expect(verifyLicence(old, [rawPublicKeyB64(publicKey)])).toMatchObject({ id: 'L-1' });
    expect(() => verifyLicence(JSON.stringify({ ...file, format: 'other/1' }), [rawPublicKeyB64(publicKey)])).toThrow(/not a licence/);
  });

  it('update bundles keep their old format name', () => {
    expect(LEGACY_FORMAT).toBe('technician-update/1');
  });
});

describe('checksum DB of PLCs set up before the rename', () => {
  const node = (db: string, kind: string): [string, NodeMapping] => [
    `db:${db}.${kind}`,
    { key: `db:${db}.${kind}`, label: `${db}.${kind}`, nodeId: `ns=3;s="${db}"."${kind}"`, datatype: 'Byte[]' },
  ];

  it('is found as "Technician_Checksum" when the program has no "Tagzon_Checksum"', () => {
    const map = new Map([node(LEGACY_CHECKSUM_DB, 'Standard'), node(LEGACY_CHECKSUM_DB, 'Safety')]);
    expect(checksumDbIn(map)).toBe('Technician_Checksum');
    expect(checksumKeysIn(map)).toEqual(['db:Technician_Checksum.Standard', 'db:Technician_Checksum.Safety']);
    expect(checksumNodes(map).standard?.nodeId).toBe('ns=3;s="Technician_Checksum"."Standard"');
  });

  it('prefers "Tagzon_Checksum" when both are there, and finds nothing when neither is', () => {
    const both = new Map([node(LEGACY_CHECKSUM_DB, 'Standard'), node(CHECKSUM_DB, 'Standard')]);
    expect(checksumKeysIn(both)).toEqual(['db:Tagzon_Checksum.Standard']);
    expect(checksumNodes(new Map())).toEqual({});
    expect(checksumDbIn(new Map())).toBe(CHECKSUM_DB);
  });
});
