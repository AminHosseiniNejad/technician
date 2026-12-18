import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProgramStatus } from '@technician/api-contract';
import { buildHelperCommand, changesAfterUpload, isZeroHex, programBanner, psArg, shortHex, skipReasonKey, statusBadgeKey } from './sync/programSync';

const versions = [
  { id: 'v3', seq: 3 },
  { id: 'v2', seq: 2 },
];
const base: ProgramStatus = { state: 'ok', latestVersionId: 'v3', latestVersionAt: '2026-12-01T10:00:00Z', changesAfterUpload: [] };

describe('program status banner', () => {
  it('shows nothing for ok or no status', () => {
    expect(programBanner(undefined, versions)).toBeNull();
    expect(programBanner(base, versions)).toBeNull();
    expect(statusBadgeKey('ok')).toBeNull();
  });

  it('no-version offers upload', () => {
    const b = programBanner({ state: 'no-version', changesAfterUpload: [] }, [])!;
    expect(b).toMatchObject({ titleKey: 'sync.banner.noVersion.title', upload: true, tone: 'info' });
    expect(b.confirmVersionId).toBeUndefined();
  });

  it('change-logged picks singular/plural text and the latest version', () => {
    const one = { entryId: 'e1', title: 'A', occurredAt: '2026-12-02T10:00:00Z', authorName: 'X' };
    const b1 = programBanner({ ...base, state: 'change-logged', changesAfterUpload: [one] }, versions)!;
    expect(b1).toMatchObject({ textKey: 'sync.banner.changeLogged.one', tone: 'warn', upload: true, vars: { n: 1, version: '#3' } });
    const b2 = programBanner({ ...base, state: 'change-logged', changesAfterUpload: [one, { ...one, entryId: 'e2' }] }, versions)!;
    expect(b2.textKey).toBe('sync.banner.changeLogged.many');
    expect(b2.vars.n).toBe(2);
  });

  it('drift names the confirmed version and the time, partial download has its own text', () => {
    const drift: ProgramStatus = {
      ...base,
      state: 'drift',
      drift: {
        current: { standard: 'aa', at: '2026-12-08T10:00:00Z', quality: 'Good' },
        baseline: { standard: 'bb', versionId: 'v2', confirmedAt: '2026-11-01T00:00:00Z', confirmedByName: 'A' },
        driftSince: '2026-12-08T09:00:00Z',
        nodes: {},
      },
    };
    const b = programBanner(drift, versions)!;
    expect(b).toMatchObject({ textKey: 'sync.banner.drift.text', tone: 'error', confirmVersionId: 'v3', vars: { version: '#2', sinceIso: '2026-12-08T09:00:00Z' } });
    const p = programBanner({ ...drift, drift: { ...drift.drift!, current: { standard: '0000000000000000', at: '', quality: 'Good' } } }, versions)!;
    expect(p.textKey).toBe('sync.banner.drift.partial');
    expect(statusBadgeKey('drift')).toBe('sync.badge.drift');
  });

  it('unconfirmed offers confirm of the latest version, no upload', () => {
    const b = programBanner({ ...base, state: 'unconfirmed' }, versions)!;
    expect(b).toMatchObject({ titleKey: 'sync.banner.unconfirmed.title', confirmVersionId: 'v3', upload: false, vars: { version: '#3' } });
  });
});

describe('change entries after upload', () => {
  const e = (id: string, type: 'change' | 'fix', createdAt: string, programChanged?: boolean) => ({ id, type, createdAt, programChanged });
  it('keeps only program changes written after the latest upload, newest first', () => {
    const list = [
      e('before', 'change', '2026-11-30T10:00:00Z', true),
      e('after-off', 'change', '2026-12-02T10:00:00Z', false),
      e('after-default', 'change', '2026-12-02T11:00:00Z'),
      e('fix', 'fix', '2026-12-03T10:00:00Z'),
      e('fix-flag', 'fix', '2026-12-04T10:00:00Z', true),
      e('after', 'change', '2026-12-05T10:00:00Z', true),
    ];
    expect(changesAfterUpload(list, '2026-12-01T00:00:00Z').map((x) => x.id)).toEqual(['after', 'fix-flag', 'after-default']);
  });
  it('counts all when nothing is uploaded yet', () => {
    expect(changesAfterUpload([e('a', 'change', '2020-01-01T00:00:00Z')], undefined)).toHaveLength(1);
  });
});

describe('export helper command line', () => {
  afterEach(() => vi.restoreAllMocks());

  it('quotes the project path (spaces) and formats the arguments', () => {
    const cmd = buildHelperCommand({ projectPath: 'C:\\Projekt\\Linje 2\\TB01.ap20', apiUrl: 'https://tech.example.com/', machineId: 'm1', token: 'tut_abc123' });
    expect(cmd).toBe('.\\Export-ToTechnician.ps1 -ProjectPath "C:\\Projekt\\Linje 2\\TB01.ap20" -ApiUrl https://tech.example.com -MachineId m1 -Token tut_abc123');
  });

  it('escapes PowerShell specials and quotes unsafe values', () => {
    expect(psArg('a b')).toBe('"a b"');
    expect(psArg('C:\\x$y"`z', true)).toBe('"C:\\x`$y`"``z"');
    expect(psArg('')).toBe('""');
    expect(psArg('m-1')).toBe('m-1');
  });

  it('never logs: the builder only formats', () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    const cmd = buildHelperCommand({ projectPath: 'C:\\p.ap20', apiUrl: 'http://x', machineId: 'm1', token: 'secret-token' });
    expect(cmd.split('secret-token')).toHaveLength(2);
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });
});

describe('checksum hex', () => {
  it('shortens long hex, keeps short values, normalises', () => {
    expect(shortHex('3fa1c2d4e5f60718')).toBe('3fa1…0718');
    expect(shortHex('0x3F A1 C2 D4 E5 F6 07 18')).toBe('3fa1…0718');
    expect(shortHex('abcd')).toBe('abcd');
    expect(shortHex(undefined)).toBe('');
    expect(shortHex('3fa1c2d4e5f60718', 6, 2)).toBe('3fa1c2…18');
  });
  it('detects all-zero (partial download)', () => {
    expect(isZeroHex('0000000000000000')).toBe(true);
    expect(isZeroHex('00 00 00 00')).toBe(true);
    expect(isZeroHex('0000000000000001')).toBe(false);
    expect(isZeroHex(undefined)).toBe(false);
  });
  it('maps known skip reasons', () => {
    expect(skipReasonKey('know-how protected')).toBe('sync.skip.knowHow');
    expect(skipReasonKey('System block')).toBe('sync.skip.system');
    expect(skipReasonKey('something else')).toBeNull();
  });
});

describe('mock program sync', () => {
  it('seeds drift / change-logged / ok and confirm clears drift', async () => {
    sessionStorage_polyfill();
    const { mockApi } = await import('./api/mock');
    await mockApi.login({ username: 'admin', password: 'admin' });
    const m1 = await mockApi.getProgramStatus('m1');
    expect(m1.state).toBe('drift');
    expect(m1.drift?.logbookEntryId).toBeTruthy();
    const auto = await mockApi.getEntry(m1.drift!.logbookEntryId!);
    expect((auto as { detectedBy?: string }).detectedBy).toBe('checksum');
    const m2 = await mockApi.getProgramStatus('m2');
    expect(m2.state).toBe('change-logged');
    expect(m2.changesAfterUpload).toHaveLength(1);
    expect((await mockApi.getProgramStatus('m3')).state).toBe('ok');
    const list = await mockApi.listMachines();
    expect(list.map((m) => (m as { programStatus?: string }).programStatus)).toEqual(['drift', 'change-logged', 'ok']);
    const tokens = await mockApi.listUploadTokens('m1');
    expect(tokens.filter((t) => t.revokedAt)).toHaveLength(1);
    const v2 = (await mockApi.listVersions('m1')).find((v) => v.id === 'm1-v2') as { manifest?: { skipped: unknown[] } };
    expect(v2.manifest?.skipped).toHaveLength(3);
    const after = await mockApi.confirmProgram('m1', 'm1-v2');
    expect(after.state).not.toBe('drift');
    expect(after.drift?.baseline?.standard).toBe(after.drift?.current?.standard);
  });
});

/** The mock keeps the demo login in sessionStorage; vitest runs in node. */
function sessionStorage_polyfill() {
  if (typeof globalThis.sessionStorage !== 'undefined') return;
  const m = new Map<string, string>();
  (globalThis as { sessionStorage?: unknown }).sessionStorage = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}
