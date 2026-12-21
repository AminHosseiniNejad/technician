/**
 * In-memory implementation of the Api interface (VITE_MOCK=1). Doubles as the clickable demo.
 * State lives in memory and resets on reload; only the demo login survives in sessionStorage.
 */
import type { DeletedMachine, Machine, MachineDocument, MachineInput, ProgramModel, PublicMachineR1, User, UserWithStatus, VersionDetail, VersionSummary } from '@tagzon/api-contract';
import { ApiRequestError, notifyUnauthorized, saveBlob, sha256Hex, type Api } from '../client';
import { buildProgram } from './program';
import * as an from './analysis';
import { createR0 } from './r0';
import { createR1, HARDWARE_S7300 } from './r1';
import { createR2 } from './r2';
import { createR3 } from './r3';
import { createAlarmArchive } from './alarmArchive';
import { createSync } from './sync';
import { createHmi } from './hmi';
import { createBranding } from './branding';

const delay = (ms = 120) => new Promise((r) => setTimeout(r, ms));
const SESSION_KEY = 'tagzon.mock.user';

/** Demo accounts by username. Generic names only. */
export interface MockAccount {
  password: string;
  user: UserWithStatus;
}
const USERS: Record<string, MockAccount> = {};
function seedUser(id: string, username: string, displayName: string, role: User['role'], password: string, createdAt: string, extra: Partial<UserWithStatus> = {}) {
  USERS[username] = { password, user: { id, username, displayName, role, locale: 'sv', disabled: false, createdAt, ...extra } };
}
seedUser('u1', 'admin', 'Admin (demo)', 'admin', 'admin', '2026-09-01T08:00:00Z');
seedUser('u2', 'tekniker', 'Tekniker (demo)', 'technician', 'tekniker', '2026-09-01T08:05:00Z');
seedUser('u3', 'skift.b', 'Tekniker B', 'technician', 'tekniker', '2026-09-15T06:00:00Z');
seedUser('u4', 'el.c', 'Elektriker C', 'technician', 'tekniker', '2026-09-15T06:10:00Z', { locale: 'en' });
seedUser('u5', 'konsult', 'Driftsättare (extern)', 'technician', 'tekniker', '2026-09-20T07:00:00Z', { disabled: true });

const publicUser = ({ id, username, displayName, role, locale }: UserWithStatus): User => ({ id, username, displayName, role, locale });

interface StoredVersion {
  summary: VersionSummary;
  model: ProgramModel;
}

interface StoredDoc {
  doc: MachineDocument;
  blob?: Blob;
}

const machines: Machine[] = [
  {
    id: 'm1',
    publicSlug: 'k7f3q9',
    name: 'Transportband TB-01',
    site: 'Fabrik A',
    line: 'Linje 2',
    serial: 'SN-1001',
    description: 'Transportband med inloppsventil och frekvensomriktare. Migrerad från S7-300 till S7-1500.',
    createdAt: '2026-09-02T08:00:00Z',
    documentCount: 0,
  },
  {
    id: 'm2',
    publicSlug: 'p2x8w4',
    name: 'Pumpstation PS-2',
    site: 'Fabrik A',
    line: 'Utilities',
    serial: 'SN-2002',
    createdAt: '2026-10-14T08:00:00Z',
    documentCount: 0,
  },
  {
    id: 'm3',
    publicSlug: 'r5n1c6',
    name: 'Press PR-3',
    site: 'Fabrik B',
    line: 'Linje 1',
    serial: 'SN-3003',
    createdAt: '2026-11-20T08:00:00Z',
    documentCount: 0,
  },
];

const versions = new Map<string, StoredVersion>();
const docs: StoredDoc[] = [];

function hashOf(s: string): string {
  // Not cryptographic, only a stable demo identity (64 hex chars like SHA-256).
  let h1 = 0x811c9dc5;
  let out = '';
  for (let round = 0; round < 8; round++) {
    for (let i = 0; i < s.length; i++) h1 = Math.imul(h1 ^ (s.charCodeAt(i) + round), 16777619) >>> 0;
    out += h1.toString(16).padStart(8, '0');
  }
  return out;
}

function addVersion(machineId: string, model: ProgramModel, label: string | undefined, createdAt: string, exportHash: string): VersionSummary {
  const seq = [...versions.values()].filter((v) => v.summary.machineId === machineId).length + 1;
  const summary: VersionSummary = {
    id: `${machineId}-v${seq}`,
    machineId,
    seq,
    exportHash,
    label,
    tool: model.source.tool,
    toolVersion: model.source.toolVersion,
    plc: model.plc,
    createdAt,
    createdBy: 'Admin (demo)',
    stats: an.stats(model),
  };
  versions.set(summary.id, { summary, model });
  return summary;
}

function addDoc(machineId: string, d: Omit<MachineDocument, 'id' | 'machineId' | 'version' | 'sha256' | 'createdBy'>, blob?: Blob): MachineDocument {
  const same = docs.filter((x) => x.doc.machineId === machineId && x.doc.title === d.title);
  const doc: MachineDocument = {
    ...d,
    id: `d${docs.length + 1}`,
    machineId,
    version: same.length + 1,
    sha256: hashOf(d.title + d.bytes),
    createdBy: 'Admin (demo)',
  };
  docs.push({ doc, blob });
  return doc;
}

addVersion('m1', buildProgram(1), 'Överlämning efter migrering', '2026-10-01T13:20:00Z', hashOf('v1'));
addVersion('m1', buildProgram(2), 'Efter idrifttagning', '2026-11-12T09:45:00Z', hashOf('v2'));
// m2 still runs an S7-300 with an ET 200M (the demo program, with the old hardware): lifecycle watch shows it.
addVersion(
  'm2',
  { ...buildProgram(1), hardware: HARDWARE_S7300, plc: { name: 'PLC_300', cpuOrderNumber: '6ES7315-2AH14-0AB0', firmware: 'V3.3' } },
  'Före migrering (S7-300)',
  '2026-10-14T09:30:00Z',
  hashOf('m2-v1'),
);
// m3: uploaded by the export helper, nothing logged since (program status ok).
const pressModel = buildProgram(2);
const pressHw = pressModel.hardware.map((h) => (h.type === 'cpu' ? { ...h, name: 'CPU 1516-3 PN/DP', orderNumber: '6ES7516-3AN02-0AB0', firmware: 'V3.1' } : h));
addVersion('m3', { ...pressModel, hardware: pressHw, plc: { ...pressModel.plc, cpuOrderNumber: '6ES7516-3AN02-0AB0', firmware: 'V3.1' } }, 'Idrifttagning', '2026-11-25T14:05:00Z', hashOf('m3-v1'));
addDoc('m1', { title: 'Bruksanvisning transportband', category: 'manual', visibility: 'public', fileName: 'bruksanvisning.pdf', contentType: 'application/pdf', bytes: 2_400_000, createdAt: '2026-10-01T13:30:00Z' });
addDoc('m1', { title: 'Försäkran om överensstämmelse', category: 'doc', visibility: 'public', fileName: 'forsakran.pdf', contentType: 'application/pdf', bytes: 180_000, createdAt: '2026-10-01T13:31:00Z' });
addDoc('m1', { title: 'Elschema', category: 'circuit-diagram', visibility: 'internal', fileName: 'elschema.pdf', contentType: 'application/pdf', bytes: 5_900_000, createdAt: '2026-10-01T13:32:00Z' });
addDoc('m1', { title: 'Överlämningsrapport migrering', category: 'handover-report', visibility: 'internal', fileName: 'overlamning.pdf', contentType: 'application/pdf', bytes: 640_000, createdAt: '2026-10-02T07:10:00Z' });
addDoc('m2', { title: 'Bruksanvisning pump', category: 'manual', visibility: 'public', fileName: 'pump.pdf', contentType: 'application/pdf', bytes: 1_100_000, createdAt: '2026-10-14T09:00:00Z' });

function currentUser(): User | null {
  try {
    const name = sessionStorage.getItem(SESSION_KEY);
    const acc = name ? USERS[name] : undefined;
    return acc && !acc.user.disabled ? publicUser(acc.user) : null;
  } catch {
    return null;
  }
}

function needUser(): User {
  const u = currentUser();
  if (!u) {
    notifyUnauthorized();
    throw new ApiRequestError(401, 'unauthorized', 'Login required');
  }
  return u;
}

function needAdmin(): User {
  const u = needUser();
  if (u.role !== 'admin') throw new ApiRequestError(403, 'forbidden', 'Admin only');
  return u;
}

const notFound = (what: string) => new ApiRequestError(404, 'not-found', `${what} not found`);
const noWrite = () => new ApiRequestError(409, 'conflict', 'Writing is not available in the demo');

// v0.17 demo: machine exports (sha per machine) and deleted machines, for this tab only
const GRACE_DAYS = 30;
const machineExports = new Map<string, string>();
const deletedMachines: DeletedMachine[] = [];

function machineOut(m: Machine): Machine {
  const vs = [...versions.values()].filter((v) => v.summary.machineId === m.id).map((v) => v.summary);
  const latest = vs.sort((a, b) => b.seq - a.seq)[0];
  const latestDocs = latestDocsOf(m.id);
  return { ...m, latestVersion: latest, documentCount: latestDocs.length };
}

function latestDocsOf(machineId: string): MachineDocument[] {
  const byTitle = new Map<string, MachineDocument>();
  for (const d of docs) if (d.doc.machineId === machineId) byTitle.set(d.doc.title, d.doc);
  return [...byTitle.values()];
}

function model(versionId: string): ProgramModel {
  needUser();
  const v = versions.get(versionId);
  if (!v) throw notFound('version');
  return v.model;
}

function fakeQr(m: Machine): string {
  // Not a real QR code: a deterministic pattern standing in for the server-rendered one.
  const n = 21;
  const cell = 8;
  const h = hashOf(m.publicSlug).repeat(4);
  let rects = '';
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const finder = (x < 7 && y < 7) || (x >= n - 7 && y < 7) || (x < 7 && y >= n - 7);
      let on: boolean;
      if (finder) {
        const fx = x >= n - 7 ? x - (n - 7) : x;
        const fy = y >= n - 7 ? y - (n - 7) : y;
        on = fx === 0 || fx === 6 || fy === 0 || fy === 6 || (fx >= 2 && fx <= 4 && fy >= 2 && fy <= 4);
      } else on = parseInt(h[(y * n + x) % h.length]!, 16) % 2 === 0;
      if (on) rects += `<rect x="${16 + x * cell}" y="${16 + y * cell}" width="${cell}" height="${cell}"/>`;
    }
  const name = m.name.replace(/[<&>]/g, '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 240" width="50mm" height="60mm"><rect width="200" height="240" fill="#fff"/><g fill="#000">${rects}</g><text x="100" y="212" font-family="sans-serif" font-size="14" text-anchor="middle">${name}</text><text x="100" y="230" font-family="sans-serif" font-size="9" text-anchor="middle" fill="#666">DEMO – /m/${m.publicSlug}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function fileUrl(d: StoredDoc): string {
  const blob = d.blob ?? new Blob([`Demo document\n\n${d.doc.title}\n(${d.doc.fileName})\n\nThe mock API has no real files.`], { type: 'text/plain' });
  return URL.createObjectURL(blob);
}

const r0 = createR0({
  users: USERS,
  machines,
  needUser,
  needAdmin,
  currentUser,
  publicUser,
  delay,
  notFound,
  latestVersionId: (machineId) =>
    [...versions.values()].filter((v) => v.summary.machineId === machineId).sort((a, b) => b.summary.seq - a.summary.seq)[0]?.summary.id,
  versionMachine: (versionId) => versions.get(versionId)?.summary.machineId,
  model: (versionId) => versions.get(versionId)?.model,
  hashOf,
});

function newMachine(input: MachineInput): Machine {
  const m: Machine = {
    ...input,
    id: `m${machines.length + 1}`,
    publicSlug: Math.random().toString(36).slice(2, 8),
    createdAt: new Date().toISOString(),
    documentCount: 0,
  };
  machines.push(m);
  return machineOut(m);
}

const r1 = createR1({
  machines,
  needUser,
  needAdmin,
  delay,
  notFound,
  latestVersionId: (machineId) =>
    [...versions.values()].filter((v) => v.summary.machineId === machineId).sort((a, b) => b.summary.seq - a.summary.seq)[0]?.summary.id,
  versionMachine: (versionId) => versions.get(versionId)?.summary.machineId,
  model: (versionId) => versions.get(versionId)?.model,
  addDoc,
  latestDocsOf,
  createMachine: newMachine,
  saveEntryAs: r0.saveEntryAs,
  audit: r0.audit,
  fakeQr,
});

const r2 = createR2({
  needUser,
  needAdmin,
  delay,
  notFound,
  versionMachine: (versionId) => versions.get(versionId)?.summary.machineId,
  model: (versionId) => versions.get(versionId)?.model,
  saveEntryAs: r0.saveEntryAs,
  logbookCount: async (machineId, ref) => (await r0.api.listLogbook(machineId, { linked: ref, limit: 500 })).length,
});

const r3 = createR3({
  machines,
  needUser,
  needAdmin,
  delay,
  notFound,
  latestVersionId: (machineId) =>
    [...versions.values()].filter((v) => v.summary.machineId === machineId).sort((a, b) => b.summary.seq - a.summary.seq)[0]?.summary.id,
  model: (versionId) => versions.get(versionId)?.model,
});

const versionsOf = (machineId: string) =>
  [...versions.values()]
    .filter((v) => v.summary.machineId === machineId)
    .map((v) => v.summary)
    .sort((a, b) => b.seq - a.seq);

const sync = createSync({
  machines,
  needUser,
  needAdmin,
  delay,
  notFound,
  versionsOf,
  listEntries: (machineId) => r0.api.listLogbook(machineId, { limit: 1000 }),
  saveEntryAs: r0.saveEntryAs,
  audit: r0.audit,
});
sync.seed();

// v0.7: the conveyor's second version (and later uploads) carries the demo Comfort panel HMI_1; version 1 has none.
const hmi = createHmi({
  needUser,
  delay,
  notFound,
  hasHmi: (vid) => {
    const v = versions.get(vid);
    return !!v && v.summary.machineId === 'm1' && v.summary.seq >= 2;
  },
});

const branding = createBranding({ needAdmin, delay });

// v0.16 alarm tree and archiver, on top of the simulated PLC and the R3 node mapping / trend series
const alarmArchive = createAlarmArchive({ needUser, needAdmin, delay, notFound, nodeMappings: (mid) => r3.api.nodeMappings(mid), samples: (mid, q) => r3.api.samples(mid, q) });

export const mockApi: Api = {
  ...branding.api,
  ...r0.api,
  ...r1.api,
  ...r2.api,
  ...r3.api,
  ...sync.api,
  ...hmi.api,
  ...alarmArchive.api,

  // Logbook routes carry the v0.6 flags (programChanged, detectedBy).
  async listLogbook(machineId, q) {
    return (await r0.api.listLogbook(machineId, q)).map(sync.decorateEntry);
  },
  async listOpenEntries() {
    return (await r0.api.listOpenEntries()).map(sync.decorateEntry);
  },
  async getEntry(id) {
    return sync.decorateEntry(await r0.api.getEntry(id));
  },
  async saveEntry(id, input) {
    const saved = await r0.api.saveEntry(id, input);
    sync.rememberInput(id, input);
    return sync.decorateEntry(saved);
  },

  async login(req) {
    await delay();
    const u = USERS[req.username.trim().toLowerCase()];
    if (!u || u.password !== req.password || u.user.disabled) throw new ApiRequestError(401, 'unauthorized', 'Wrong username or password');
    sessionStorage.setItem(SESSION_KEY, u.user.username);
    r0.audit(u.user.displayName, 'auth.login', 'user', u.user.id, `${u.user.username} logged in`);
    return publicUser(u.user);
  },
  async me() {
    await delay(30);
    return currentUser();
  },
  async logout() {
    sessionStorage.removeItem(SESSION_KEY);
  },

  async listMachines(q, retired) {
    await delay();
    needUser();
    const s = q?.trim().toLowerCase();
    const list = machines
      .filter((m) => (retired === 'include' ? true : retired === 'only' ? !!m.retired : !m.retired))
      .filter((m) => !s || [m.name, m.site, m.line, m.serial].some((x) => x?.toLowerCase().includes(s)))
      .map(machineOut);
    return Promise.all(list.map(sync.withStatus));
  },
  async getMachine(id) {
    await delay(60);
    needUser();
    const m = machines.find((x) => x.id === id);
    if (!m) throw notFound('machine');
    return sync.withStatus(machineOut(m));
  },
  async createMachine(input) {
    await delay();
    needAdmin();
    if (!input.name?.trim()) throw new ApiRequestError(400, 'bad-request', 'name is required');
    return newMachine(input);
  },
  async getMachineRemoval(id) {
    await delay();
    needAdmin();
    if (!machines.some((x) => x.id === id)) throw notFound('machine');
    const logbookEntries = (await r0.api.listLogbook(id, { limit: 500 })).length;
    const pending = machines.find((x) => x.id === id)?.deletion;
    return {
      canRemove: logbookEntries === 0,
      exportRequired: logbookEntries > 0,
      graceDays: GRACE_DAYS,
      ...(pending ? { pending } : {}),
      blockers: { logbookEntries, maintenanceAnnexes: 0 },
      deletes: { versions: versionsOf(id).length, documents: latestDocsOf(id).length, loopChecks: 0, alarmDatasets: 0, documentDrafts: 0, automations: 0, uploadTokens: 0, onlineConnection: false },
    };
  },
  // v0.12 writing values: never in the demo (no PLC, no passkeys)
  async listPasskeys() {
    return [];
  },
  async passkeyOptions() {
    throw noWrite();
  },
  async addPasskey() {
    throw noWrite();
  },
  async removePasskey() {
    throw noWrite();
  },
  async writeChallenge() {
    throw noWrite();
  },
  async getWrite() {
    return { enabled: false, gatewayReady: false, allow: [], me: { level: 'none', origin: 'remote', passkeys: 0, blockers: ['Writing is not available in the demo'] } };
  },
  async setWrite() {
    throw noWrite();
  },
  async addWriteAllow() {
    throw noWrite();
  },
  async removeWriteAllow() {
    throw noWrite();
  },
  async listWriteRequests() {
    return [];
  },
  async requestWrite() {
    throw noWrite();
  },
  async decideWrite() {
    throw noWrite();
  },
  async cancelWrite() {
    throw noWrite();
  },
  async setWriteLevel() {
    throw noWrite();
  },
  async deleteMachine(id) {
    const r = await this.getMachineRemoval(id);
    if (!r.canRemove) throw new ApiRequestError(409, 'conflict', 'This machine has logbook entries and cannot be deleted');
    const m = machines.find((x) => x.id === id)!;
    deletedMachines.unshift({ machineId: id, name: m.name, site: m.site, line: m.line, serial: m.serial, requestedByName: needAdmin().displayName, deletedAt: new Date().toISOString(), counts: { versions: r.deletes.versions, documents: r.deletes.documents } });
    machines.splice(
      machines.findIndex((x) => x.id === id),
      1,
    );
  },
  // v0.17 retiring and deleting (the demo never deletes for good: the grace period outlives the browser tab)
  async retireMachine(id, reason) {
    await delay();
    const u = needAdmin();
    const m = machines.find((x) => x.id === id);
    if (!m) throw notFound('machine');
    if (!m.retired) m.retired = { at: new Date().toISOString(), byName: u.displayName, ...(reason?.trim() ? { reason: reason.trim() } : {}) };
    return this.getMachine(id);
  },
  async reinstateMachine(id) {
    await delay();
    needAdmin();
    const m = machines.find((x) => x.id === id);
    if (!m) throw notFound('machine');
    if (m.deletion) throw new ApiRequestError(409, 'conflict', 'Cancel the pending deletion first');
    delete m.retired;
    return this.getMachine(id);
  },
  async downloadMachineExport(id) {
    await delay();
    needAdmin();
    const m = machines.find((x) => x.id === id);
    if (!m) throw notFound('machine');
    const logbook = await r0.api.listLogbook(id, { limit: 500 });
    const data = new TextEncoder().encode(JSON.stringify({ format: 'tagzon-machine-export (demo)', exportedAt: new Date().toISOString(), machine: machineOut(m), logbook }, null, 2));
    const sha256 = await sha256Hex(data);
    const fileName = `tagzon-machine-${m.name.replace(/[^\w.-]+/g, '_')}-demo.json`;
    saveBlob(new Blob([data], { type: 'application/json' }), fileName);
    machineExports.set(id, sha256);
    return { sha256, fileName, bytes: data.length };
  },
  async requestMachineDeletion(id, input) {
    await delay();
    const u = needAdmin();
    const m = machines.find((x) => x.id === id);
    if (!m) throw notFound('machine');
    if (m.deletion) throw new ApiRequestError(409, 'conflict', 'A deletion of this machine is already pending');
    if (input.confirmName.trim() !== m.name.trim()) throw new ApiRequestError(400, 'bad-request', 'The typed name does not match the machine name');
    const reason = input.reason.trim();
    if (reason.length < 10) throw new ApiRequestError(400, 'bad-request', 'Give a reason (10 characters at least)');
    const r = await this.getMachineRemoval(id);
    if (r.exportRequired && (!input.exportSha256 || machineExports.get(id) !== input.exportSha256)) throw new ApiRequestError(409, 'export-required', 'Download the machine export first');
    const now = new Date();
    m.retired ??= { at: now.toISOString(), byName: u.displayName, reason };
    m.deletion = { requestedAt: now.toISOString(), dueAt: new Date(now.getTime() + GRACE_DAYS * 86_400_000).toISOString(), byName: u.displayName, reason, ...(r.exportRequired ? { exportSha256: input.exportSha256 } : {}) };
    return this.getMachine(id);
  },
  async cancelMachineDeletion(id) {
    await delay();
    needAdmin();
    const m = machines.find((x) => x.id === id);
    if (!m) throw notFound('machine');
    delete m.deletion;
    return this.getMachine(id);
  },
  async listDeletedMachines() {
    await delay();
    needAdmin();
    return deletedMachines;
  },
  // v0.18 the demo runs on an internal licence for every machine; licence files are not installed here
  async licence() {
    await delay(40);
    needUser();
    const active = machines.filter((m) => !m.retired);
    return {
      state: 'active',
      licence: { id: 'DEMO', type: 'internal', customer: 'Demo', machines: null, features: ['logbook', 'alarms', 'lifecycle', 'live', 'write', 'ai'], issuedAt: '2026-12-01T00:00:00.000Z' },
      features: ['logbook', 'alarms', 'lifecycle', 'live', 'write', 'ai'],
      machines: { limit: null, active: active.length, covered: active.map((m) => m.id) },
      installationId: '00000000-0000-4000-8000-00000000demo'.slice(0, 36),
      warnings: [],
    };
  },
  async installLicence() {
    await delay();
    needAdmin();
    throw new ApiRequestError(400, 'bad-request', 'Licence files are not installed in the demo');
  },
  async removeLicence() {
    await delay();
    needAdmin();
    throw new ApiRequestError(400, 'bad-request', 'The demo licence cannot be removed');
  },
  async setLicenceSeats() {
    await delay();
    needAdmin();
    throw new ApiRequestError(400, 'bad-request', 'The demo licence covers every machine');
  },
  qrSvgUrl(id) {
    const m = machines.find((x) => x.id === id);
    return m ? fakeQr(m) : '';
  },

  async listVersions(mid) {
    await delay();
    needUser();
    return versionsOf(mid).map(sync.decorateVersion);
  },
  async getVersion(vid) {
    await delay();
    const m = model(vid);
    const s = versions.get(vid)!.summary;
    const detail: VersionDetail = sync.decorateVersion({ ...s, files: m.source.files, diagnostics: m.diagnostics });
    return detail;
  },
  async uploadVersion(mid, files, label, onProgress) {
    needAdmin();
    if (!machines.some((m) => m.id === mid)) throw notFound('machine');
    for (let i = 1; i <= 10; i++) {
      await delay(80);
      onProgress?.(i / 10);
    }
    const hash = hashOf(files.map((f) => `${f.name}:${f.file.size}`).sort().join('|'));
    if ([...versions.values()].some((v) => v.summary.machineId === mid && v.summary.exportHash === hash)) {
      throw new ApiRequestError(409, 'conflict', 'This export is already stored for this machine');
    }
    // The mock cannot parse exports: the new version reuses the latest demo program.
    const v = addVersion(mid, buildProgram(2), label || undefined, new Date().toISOString(), hash);
    sync.markManual(v.id);
    return sync.decorateVersion(v);
  },

  async listBlocks(vid) {
    await delay();
    return an.summaries(model(vid));
  },
  async getBlock(vid, bid) {
    await delay();
    const b = model(vid).blocks.find((x) => x.id === bid);
    if (!b) throw notFound('block');
    return structuredClone(b);
  },
  async listTags(vid) {
    await delay();
    return model(vid).tags;
  },
  async listHardware(vid) {
    await delay();
    return model(vid).hardware;
  },
  async search(vid, q, limit) {
    await delay(80);
    return an.search(model(vid), q, limit);
  },
  async resolveXref(vid, raw, blockId) {
    await delay(60);
    return an.resolve(model(vid), raw, blockId);
  },
  async xref(vid, key) {
    await delay(80);
    const r = an.xref(model(vid), key);
    if (!r) throw notFound('xref key');
    return r;
  },
  async callTree(vid) {
    await delay();
    return an.callTree(model(vid));
  },
  async unresolved(vid) {
    await delay();
    return an.unresolved(model(vid));
  },
  async diff(vid, other) {
    await delay();
    return an.diffBlocks(model(vid), model(other));
  },
  async blockDiff(vid, other, bid) {
    await delay();
    const d = an.diffBlock(model(vid), model(other), bid);
    if (!d) throw notFound('block');
    return d;
  },

  async listDocuments(mid) {
    await delay();
    needUser();
    return latestDocsOf(mid).sort((a, b) => a.title.localeCompare(b.title));
  },
  async uploadDocument(mid, d, onProgress) {
    needAdmin();
    for (let i = 1; i <= 5; i++) {
      await delay(80);
      onProgress?.(i / 5);
    }
    return addDoc(
      mid,
      {
        title: d.title,
        category: d.category,
        visibility: d.visibility,
        ...(d.aiGenerated ? { aiGenerated: true } : {}),
        fileName: d.file.name,
        contentType: d.file.type || 'application/octet-stream',
        bytes: d.file.size,
        createdAt: new Date().toISOString(),
      },
      d.file,
    );
  },
  documentFileUrl(id) {
    const d = docs.find((x) => x.doc.id === id);
    return d ? fileUrl(d) : '';
  },

  async publicMachine(slug) {
    await delay();
    const m = machines.find((x) => x.publicSlug === slug);
    if (!m) return null;
    const { publicSbom: _hidden, ...compliance } = r1.publicCompliance(m.id) ?? {};
    void _hidden;
    const out: PublicMachineR1 = {
      name: m.name,
      site: m.site,
      line: m.line,
      serial: m.serial,
      compliance,
      hasSbom: r1.hasSbom(m.id),
      documents: latestDocsOf(m.id)
        .filter((d) => d.visibility === 'public')
        .map(({ id, title, category, fileName, contentType, bytes, createdAt, version, sha256 }) => ({ id, title, category, fileName, contentType, bytes, createdAt, version, sha256 })),
    };
    return out;
  },
  publicDocumentUrl(slug, id) {
    const m = machines.find((x) => x.publicSlug === slug);
    const d = docs.find((x) => x.doc.id === id && x.doc.machineId === m?.id && x.doc.visibility === 'public');
    return d ? fileUrl(d) : '';
  },
};
