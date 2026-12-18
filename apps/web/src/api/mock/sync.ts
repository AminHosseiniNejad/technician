/**
 * Mock of the v0.6 program sync routes: upload tokens, program status (logbook reminder + checksum drift),
 * confirm, plus the extra fields on versions (source, token name, manifest), entries (programChanged,
 * detectedBy) and machines (programStatus). Demo: m1 drifted yesterday, m2 has a logged change after its
 * upload, m3 is ok. Nothing here (or anywhere in Technician) writes to a PLC.
 */
import type {
  DriftStatus,
  EntryInput,
  ExportManifest,
  LogbookEntry,
  Machine,
  ProgramStatus,
  SaveEntryResponse,
  UploadToken,
  UploadTokenCreated,
  User,
  VersionSummary,
} from '@technician/api-contract';
import { ApiRequestError, type Api } from '../client';
import { changesAfterUpload } from '../../sync/programSync';
import type { EntryInputSync, LogbookEntrySync, MachineSync, VersionSource, VersionSummarySync } from '../../sync/types';

interface SyncDeps {
  machines: Machine[];
  needUser: () => User;
  needAdmin: () => User;
  delay: (ms?: number) => Promise<unknown>;
  notFound: (what: string) => ApiRequestError;
  /** All version summaries of a machine, newest first. */
  versionsOf: (machineId: string) => VersionSummary[];
  /** Raw logbook of a machine (not decorated). */
  listEntries: (machineId: string) => Promise<LogbookEntry[]>;
  saveEntryAs: (id: string, input: EntryInput, user: Pick<User, 'displayName'>, at?: string) => SaveEntryResponse;
  audit: (userName: string, action: string, objectType: string, objectId: string | undefined, summary: string, at?: string) => void;
}

type SyncApi = Pick<Api, 'getProgramStatus' | 'confirmProgram' | 'listUploadTokens' | 'createUploadToken' | 'revokeUploadToken' | 'downloadTiaExportKit'>;

interface DriftState {
  current?: { standard?: string; safety?: string; quality: string };
  baseline?: NonNullable<DriftStatus['baseline']>;
  driftSince?: string;
  logbookEntryId?: string;
  nodes: DriftStatus['nodes'];
}

const NODES = { standard: 'ns=3;s="Technician_Checksum"."Standard"', safety: 'ns=3;s="Technician_Checksum"."Safety"' };

export function demoManifest(project: string, exportedAt: string, skipped: ExportManifest['skipped']): ExportManifest {
  return {
    tool: 'technician-tia-export',
    toolVersion: '0.6.0',
    tiaVersion: 'V20',
    project,
    exportedAt,
    exportedBy: 'ENG-PC02\\ingenjor',
    plcs: [{ name: 'PLC_1', blocks: 24, types: 6, tagTables: 4 }],
    hardware: true,
    skipped,
  };
}

export function createSync(d: SyncDeps) {
  const tokens: UploadToken[] = [];
  const versionMeta = new Map<string, { source: VersionSource; uploadTokenName?: string; manifest?: ExportManifest }>();
  const entryFlags = new Map<string, { programChanged?: boolean; detectedBy?: 'checksum' }>();
  const drift = new Map<string, DriftState>();

  // ------------------------------------------------------------ decoration of existing routes

  const decorateVersion = <T extends VersionSummary>(v: T): T & VersionSummarySync => ({ ...v, source: 'manual', ...versionMeta.get(v.id) });
  const decorateEntry = <T extends LogbookEntry>(e: T): T & LogbookEntrySync => {
    const f = entryFlags.get(e.id);
    return { ...e, programChanged: f?.programChanged ?? e.type === 'change', ...(f?.detectedBy ? { detectedBy: f.detectedBy } : {}) };
  };
  /** Remember the flag of a save (the r0 mock stores only the base fields). */
  const rememberInput = (id: string, input: EntryInputSync) => {
    const prev = entryFlags.get(id);
    entryFlags.set(id, { ...prev, programChanged: input.programChanged ?? input.type === 'change' });
  };

  async function status(machineId: string): Promise<ProgramStatus> {
    const latest = d.versionsOf(machineId)[0];
    const entries = (await d.listEntries(machineId)).map(decorateEntry);
    const changes = changesAfterUpload(entries, latest?.createdAt).map((e) => ({ entryId: e.id, title: e.title, occurredAt: e.occurredAt, authorName: e.authorName }));
    const ds = drift.get(machineId);
    const driftOut: DriftStatus | undefined = ds && {
      current: ds.current && { ...ds.current, at: new Date(Date.now() - 4_000).toISOString() },
      baseline: ds.baseline,
      driftSince: ds.driftSince,
      logbookEntryId: ds.logbookEntryId,
      nodes: ds.nodes,
    };
    let state: ProgramStatus['state'];
    if (!latest) state = 'no-version';
    else if (ds?.baseline && ds.driftSince) state = 'drift';
    else if (changes.length) state = 'change-logged';
    else if (ds?.current && !ds.baseline) state = 'unconfirmed';
    else state = 'ok';
    return { state, latestVersionId: latest?.id, latestVersionAt: latest?.createdAt, changesAfterUpload: changes, drift: driftOut };
  }

  const withStatus = async (m: Machine): Promise<MachineSync> => ({ ...m, programStatus: (await status(m.id)).state });

  // ------------------------------------------------------------ seed

  function seed() {
    const now = Date.now();
    const iso = (msAgo: number) => new Date(now - msAgo).toISOString();
    const H = 3_600_000;

    tokens.push(
      { id: 'ut1', machineId: 'm1', name: 'Ingenjörsdator linje 2', createdByName: 'Admin (demo)', createdAt: '2026-11-10T08:00:00Z', lastUsedAt: '2026-11-12T09:45:00Z' },
      {
        id: 'ut2',
        machineId: 'm1',
        name: 'Servicedator (gammal)',
        createdByName: 'Admin (demo)',
        createdAt: '2026-09-30T12:00:00Z',
        lastUsedAt: '2026-10-01T13:20:00Z',
        revokedAt: '2026-11-10T08:05:00Z',
      },
    );
    versionMeta.set('m1-v2', {
      source: 'tia-export-helper',
      uploadTokenName: 'Ingenjörsdator linje 2',
      manifest: demoManifest('TB01_Transportband', '2026-11-12T09:41:00Z', [
        { plc: 'PLC_1', name: 'FB200 Drive_Lib', reason: 'know-how protected' },
        { plc: 'PLC_1', name: 'FB201 Drive_Diag', reason: 'know-how protected' },
        { plc: 'PLC_1', name: 'FC210 Scale_Vendor', reason: 'know-how protected' },
      ]),
    });
    versionMeta.set('m3-v1', {
      source: 'tia-export-helper',
      uploadTokenName: 'Ingenjörsdator press',
      manifest: { ...demoManifest('PR3_Press', '2026-11-25T14:02:00Z', []), exportedBy: 'ENG-PC05\\driftsattare' },
    });

    // The program-version-2 entry describes the upload itself: no reminder for it.
    entryFlags.set('e0a1c3f2-3333-4a1e-9a01-000000000003', { programChanged: false });

    // m1: checksum drift since yesterday + the automatic logbook entry.
    const since = iso(26 * H);
    const driftEntry = '5f0c6d2e-0b1a-4c3d-8e9f-60000000a001';
    d.saveEntryAs(
      driftEntry,
      {
        machineId: 'm1',
        versionId: 'm1-v2',
        type: 'change',
        title: 'Programmet i CPU:n har ändrats',
        body: 'Kontrollsumman för standardprogrammet ändrades från 3fa1…0718 till c4d2…f856. Senast bekräftade version: #2. Säkerhetsprogrammet är oförändrat.',
        occurredAt: since,
        safety: false,
      },
      { displayName: 'Technician (automatiskt)' },
      iso(26 * H - 60_000),
    );
    entryFlags.set(driftEntry, { programChanged: true, detectedBy: 'checksum' });
    d.audit('Technician (automatiskt)', 'program.drift', 'machine', 'm1', 'checksum differs from confirmed version #2', iso(26 * H - 60_000));
    drift.set('m1', {
      current: { standard: 'c4d27a9e01b3f856', safety: '9b0e44a17c2d5e30', quality: 'Good' },
      baseline: { standard: '3fa1c2d4e5f60718', safety: '9b0e44a17c2d5e30', versionId: 'm1-v2', confirmedAt: '2026-11-12T11:00:00Z', confirmedByName: 'Admin (demo)' },
      driftSince: since,
      logbookEntryId: driftEntry,
      nodes: NODES,
    });

    // m2: a program change logged after the latest upload.
    d.saveEntryAs(
      '5f0c6d2e-0b1a-4c3d-8e9f-60000000a002',
      {
        machineId: 'm2',
        versionId: 'm2-v1',
        type: 'change',
        title: 'Efterlöptid pump P2 höjd till 8 s',
        body: 'Ändrat i FB_PumpCtrl online (efterlöptid 5 s → 8 s) för att undvika tryckslag. Projektet på servicedatorn är sparat.',
        occurredAt: iso(3 * 24 * H),
      },
      { displayName: 'Elektriker C' },
      iso(3 * 24 * H - 5 * 60_000),
    );
  }

  // ------------------------------------------------------------ routes

  const api: SyncApi = {
    async getProgramStatus(mid) {
      await d.delay(60);
      d.needUser();
      if (!d.machines.some((m) => m.id === mid)) throw d.notFound('machine');
      return status(mid);
    },
    async confirmProgram(mid, versionId) {
      await d.delay(200);
      const u = d.needAdmin();
      if (!d.versionsOf(mid).some((v) => v.id === versionId)) throw d.notFound('version');
      const ds = drift.get(mid);
      if (!ds?.current || ds.current.quality !== 'Good') throw new ApiRequestError(409, 'conflict', 'No current Good checksum value');
      ds.baseline = { standard: ds.current.standard, safety: ds.current.safety, versionId, confirmedAt: new Date().toISOString(), confirmedByName: u.displayName };
      ds.driftSince = undefined;
      d.audit(u.displayName, 'program.confirm', 'version', versionId, 'confirmed against the CPU checksum');
      return status(mid);
    },
    async listUploadTokens(mid) {
      await d.delay();
      d.needAdmin();
      return tokens.filter((x) => x.machineId === mid).map((x) => ({ ...x }));
    },
    async downloadTiaExportKit() {
      d.needAdmin();
      throw new ApiRequestError(409, 'helper-missing', 'The demo has no TIA export kit: run the real server');
    },
    async createUploadToken(mid, name) {
      await d.delay(200);
      const u = d.needAdmin();
      if (!d.machines.some((m) => m.id === mid)) throw d.notFound('machine');
      const n = name.trim();
      if (!n || n.length > 120) throw new ApiRequestError(400, 'bad-request', 'name: 1–120 characters');
      const rand = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, '0')).join('');
      const t: UploadToken = { id: `ut${tokens.length + 1}-${Date.now().toString(36)}`, machineId: mid, name: n, createdByName: u.displayName, createdAt: new Date().toISOString() };
      tokens.push(t);
      d.audit(u.displayName, 'upload-token.create', 'machine', mid, `upload token "${n}"`);
      const created: UploadTokenCreated = { ...t, token: `tut_${rand}` };
      return created;
    },
    async revokeUploadToken(id) {
      await d.delay();
      const u = d.needAdmin();
      const t = tokens.find((x) => x.id === id);
      if (!t) throw d.notFound('upload token');
      if (!t.revokedAt) {
        t.revokedAt = new Date().toISOString();
        d.audit(u.displayName, 'upload-token.revoke', 'machine', t.machineId, `upload token "${t.name}"`);
      }
    },
  };

  return {
    api,
    seed,
    withStatus,
    decorateVersion,
    decorateEntry,
    rememberInput,
    /** A manual upload from the web UI. */
    markManual: (versionId: string) => versionMeta.set(versionId, { source: 'manual' }),
  };
}
