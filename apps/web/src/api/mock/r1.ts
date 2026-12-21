/**
 * Mock of the R1 routes: lifecycle watch (built-in catalogue, a fake demo advisory, feed upload),
 * I/O list and loop checks, compliance per machine, bulk machines and the label sheet.
 * All data is fictional: "Demo Maskinbyggare AB", advisory "SSA-000000-DEMO".
 */
import type {
  AdvisoryHit,
  AdvisoryReview,
  BulkMachineRow,
  CatalogueRecord,
  EntryInput,
  FeedStatus,
  HardwareItem,
  InstalledBase,
  InstalledItem,
  IoPoint,
  LoopCheck,
  LoopPointResult,
  Machine,
  MachineCompliance,
  MachineDocument,
  ProgramModel,
  SaveEntryResponse,
  User,
} from '@tagzon/api-contract';
import { ApiRequestError, type Api } from '../client';
import * as an from './analysis';

type R1Api = Pick<
  Api,
  | 'lifecycle'
  | 'machineLifecycle'
  | 'reviewAdvisory'
  | 'sbomUrl'
  | 'lifecycleDigestUrl'
  | 'feedStatus'
  | 'uploadFeed'
  | 'ioList'
  | 'ioCsvUrl'
  | 'ioXlsxUrl'
  | 'listLoopChecks'
  | 'createLoopCheck'
  | 'getLoopCheck'
  | 'saveLoopPoint'
  | 'uploadLoopPhoto'
  | 'loopPhotoUrl'
  | 'loopPointHistory'
  | 'completeLoopCheck'
  | 'loopProtocolCsvUrl'
  | 'loopProtocolXlsxUrl'
  | 'getCompliance'
  | 'putCompliance'
  | 'compliancePackUrl'
  | 'bulkCreateMachines'
  | 'labelsUrl'
  | 'publicSbomUrl'
>;

export interface R1Deps {
  machines: Machine[];
  needUser: () => User;
  needAdmin: () => User;
  delay: (ms?: number) => Promise<unknown>;
  notFound: (what: string) => ApiRequestError;
  latestVersionId: (machineId: string) => string | undefined;
  versionMachine: (versionId: string) => string | undefined;
  model: (versionId: string) => ProgramModel | undefined;
  addDoc: (machineId: string, d: Omit<MachineDocument, 'id' | 'machineId' | 'version' | 'sha256' | 'createdBy'>, blob?: Blob) => MachineDocument;
  latestDocsOf: (machineId: string) => MachineDocument[];
  createMachine: (input: BulkMachineRow) => Machine;
  saveEntryAs: (id: string, input: EntryInput, user: Pick<User, 'displayName'>, at?: string) => SaveEntryResponse;
  audit: (userName: string, action: string, objectType: string, objectId: string | undefined, summary: string, at?: string) => void;
  fakeQr: (m: Machine) => string;
}

const lastOf = <T,>(a: T[] | undefined): T | undefined => (a && a.length ? a[a.length - 1] : undefined);
const bad = (msg: string) => new ApiRequestError(400, 'bad-request', msg);

// ---------------------------------------------------------------- demo S7-300 hardware (machine m2)

/** An S7-300 with an ET 200M: the typical "not yet migrated" machine. */
export const HARDWARE_S7300: HardwareItem[] = [
  { id: 'h300-1', name: 'PS 307 5A', type: 'ps', station: 'PLC_300', rack: 0, slot: 1, orderNumber: '6ES7307-1EA01-0AA0' },
  { id: 'h300-2', name: 'CPU 315-2 DP', type: 'cpu', station: 'PLC_300', rack: 0, slot: 2, orderNumber: '6ES7315-2AH14-0AB0', firmware: 'V3.3', networkAddress: 'MPI 2 / DP 2' },
  { id: 'h300-3', name: 'SM 321 DI 32x24VDC', type: 'io', station: 'PLC_300', rack: 0, slot: 4, parentId: 'h300-2', orderNumber: '6ES7321-1BL00-0AA0', addresses: [{ area: 'I', start: 0, length: 4 }] },
  { id: 'h300-4', name: 'SM 322 DO 32x24VDC/0.5A', type: 'io', station: 'PLC_300', rack: 0, slot: 5, parentId: 'h300-2', orderNumber: '6ES7322-1BL00-0AA0', addresses: [{ area: 'Q', start: 4, length: 4 }] },
  { id: 'h300-5', name: 'SM 331 AI 8x12Bit', type: 'io', station: 'PLC_300', rack: 0, slot: 6, parentId: 'h300-2', orderNumber: '6ES7331-7KF02-0AB0', firmware: 'V2.0', addresses: [{ area: 'I', start: 64, length: 16 }] },
  { id: 'h300-6', name: 'CP 343-1', type: 'cp', station: 'PLC_300', rack: 0, slot: 7, orderNumber: '6GK7343-1EX30-0XE0', firmware: 'V3.0', networkAddress: '192.168.1.20' },
  { id: 'h300-7', name: 'IM 153-1', type: 'im', station: 'ET200M_1', rack: 0, slot: 2, orderNumber: '6ES7153-1AA03-0XB0', networkAddress: 'DP 3' },
  { id: 'h300-8', name: 'SM 321 DI 16x24VDC', type: 'io', station: 'ET200M_1', rack: 0, slot: 4, parentId: 'h300-7', orderNumber: '6ES7321-1BH02-0AA0', addresses: [{ area: 'I', start: 8, length: 2 }] },
];

// ---------------------------------------------------------------- built-in catalogue (demo)

const THIRD_PARTY = 'Tredjepartskälla: distributörsinformation som citerar Siemens produktmeddelande (demo, ej verifierad)';
const S7300_DATES = { phaseOutDate: '2020-10-01', discontinuedDate: '2023-10-01', endOfSupportDate: '2033-09-30' };
const VERIFIED = 'SiePortal, kontrollerad 2026-11-20 (demo)';

const BUILT_IN: CatalogueRecord[] = [
  { orderNumber: '6ES7315-*', family: 'SIMATIC S7-300', description: 'CPU 315', status: 'discontinued', ...S7300_DATES, successor: 'SIMATIC S7-1500 (CPU 1515-2 PN)', source: THIRD_PARTY, confirmed: false },
  { orderNumber: '6ES7307-*', family: 'SIMATIC S7-300', description: 'PS 307', status: 'discontinued', ...S7300_DATES, successor: 'SIMATIC S7-1500 PM/PS', source: THIRD_PARTY, confirmed: false },
  { orderNumber: '6ES7321-*', family: 'SIMATIC S7-300', description: 'SM 321 digital input', status: 'discontinued', ...S7300_DATES, successor: 'S7-1500 DI / ET 200SP DI', source: THIRD_PARTY, confirmed: false },
  { orderNumber: '6ES7322-*', family: 'SIMATIC S7-300', description: 'SM 322 digital output', status: 'discontinued', ...S7300_DATES, successor: 'S7-1500 DQ / ET 200SP DQ', source: THIRD_PARTY, confirmed: false },
  { orderNumber: '6ES7331-*', family: 'SIMATIC S7-300', description: 'SM 331 analog input', status: 'discontinued', ...S7300_DATES, successor: 'S7-1500 AI / ET 200SP AI', source: THIRD_PARTY, confirmed: false },
  { orderNumber: '6GK7343-1*', family: 'SIMATIC NET S7-300', description: 'CP 343-1', status: 'discontinued', ...S7300_DATES, successor: 'CPU-integrerat PROFINET / CP 1543-1', source: THIRD_PARTY, confirmed: false },
  { orderNumber: '6ES7153-1*', family: 'SIMATIC ET 200M', description: 'IM 153-1', status: 'phase-out', phaseOutDate: '2023-10-01', successor: 'SIMATIC ET 200SP / ET 200MP', source: THIRD_PARTY, confirmed: false },
  { orderNumber: '6ES75*', family: 'SIMATIC S7-1500', status: 'active', source: VERIFIED, confirmed: true },
  { orderNumber: '6ES7155-6*', family: 'SIMATIC ET 200SP', description: 'IM 155-6', status: 'active', source: VERIFIED, confirmed: true },
  { orderNumber: '6ES7136-6*', family: 'SIMATIC ET 200SP', description: 'F-modules', status: 'active', source: VERIFIED, confirmed: true },
  { orderNumber: '6ES7134-6*', family: 'SIMATIC ET 200SP', description: 'AI', status: 'active', source: VERIFIED, confirmed: true },
  { orderNumber: '6ES7135-6*', family: 'SIMATIC ET 200SP', description: 'AQ', status: 'active', source: VERIFIED, confirmed: true },
];

function matchRecord(catalogue: CatalogueRecord[], orderNumber: string | undefined): CatalogueRecord | undefined {
  if (!orderNumber) return undefined;
  const on = orderNumber.replace(/\s+/g, '');
  const exact = catalogue.find((r) => r.orderNumber === on);
  if (exact) return exact;
  return catalogue
    .filter((r) => r.orderNumber.endsWith('*') && on.startsWith(r.orderNumber.slice(0, -1)))
    .sort((a, b) => b.orderNumber.length - a.orderNumber.length)[0];
}

// ---------------------------------------------------------------- demo advisory (fake)

const DEMO_ADVISORY = {
  id: 'SSA-000000-DEMO',
  title: 'DEMO – fiktiv säkerhetsrådgivning för att visa funktionen (ingen verklig sårbarhet)',
  cvss: 7.5,
  published: '2026-11-10',
};

function advisoryHits(item: { orderNumber?: string; firmware?: string }): Omit<AdvisoryHit, 'review'>[] {
  const on = item.orderNumber ?? '';
  if (on.startsWith('6ES7515-'))
    return [{ ...DEMO_ADVISORY, match: 'affected', reason: `artikelnummer 6ES7515-* och firmware ${item.firmware ?? '?'} < V3.1 (demo)`, fixedIn: 'V3.1' }];
  if (on.startsWith('6ES7315-'))
    return [{ ...DEMO_ADVISORY, match: 'possibly-affected', reason: 'artikelnummer 6ES7315-* matchar; firmwareintervallet är inte maskinläsbart (demo)' }];
  return [];
}

// ---------------------------------------------------------------- I/O list from hardware

interface Bit {
  area: 'I' | 'Q';
  byte: number;
  bit?: number;
}
function parseAddr(a: string | undefined): Bit | undefined {
  const m = a && /^%([IQ])(?:(\d+)\.(\d)|W(\d+))$/.exec(a);
  if (!m) return undefined;
  return m[4] !== undefined ? { area: m[1] as 'I' | 'Q', byte: Number(m[4]) } : { area: m[1] as 'I' | 'Q', byte: Number(m[2]), bit: Number(m[3]) };
}

export function buildIo(model: ProgramModel): IoPoint[] {
  const out: IoPoint[] = [];
  const tagByAddr = new Map(model.tags.filter((t) => t.address).map((t) => [t.address!, t]));
  const usesOf = (key: string) => an.xref(model, key)?.locations.length ?? 0;
  const covered: { area: 'I' | 'Q'; start: number; end: number }[] = [];
  for (const h of model.hardware) {
    if (h.type !== 'io' || !h.addresses?.length) continue;
    const safety = /^F-/.test(h.name);
    const analog = /\bA[IQO]\s?\d/.test(h.name);
    const outputOnly = /\b(F-)?(DQ|DO|AQ|AO)\b/.test(h.name);
    const inputOnly = /\b(F-)?(DI|AI)\b/.test(h.name);
    for (const range of h.addresses) {
      covered.push({ area: range.area, start: range.start, end: range.start + range.length - 1 });
      if ((outputOnly && range.area === 'I') || (inputOnly && range.area === 'Q')) continue;
      const n = safety ? 1 : analog ? Math.floor(range.length / 2) : Math.min(16, range.length * 8);
      for (let ch = 0; ch < n; ch++) {
        const address = analog ? `%${range.area}W${range.start + ch * 2}` : `%${range.area}${range.start + Math.floor(ch / 8)}.${ch % 8}`;
        const tag = tagByAddr.get(address);
        const point: IoPoint = {
          key: `${h.station ?? ''}/${h.rack ?? 0}/${h.slot ?? 0}/${h.subslot ?? 0}/${range.area === 'Q' && !outputOnly ? 100 + ch : ch}`,
          station: h.station,
          rack: h.rack,
          slot: h.slot,
          subslot: h.subslot,
          channel: ch,
          moduleName: h.name,
          moduleOrderNumber: h.orderNumber,
          direction: range.area === 'I' ? 'input' : 'output',
          signal: analog ? 'analog' : 'digital',
          address,
          symbol: tag?.name ?? (safety ? (range.area === 'I' ? 'F_Guard_Door_Ch0' : 'F_Drive_STO_Ch0') : undefined),
          comment: tag?.comment ?? (safety ? (range.area === 'I' ? 'Säkerhetsgrind, kanal 0 (F-DI)' : 'Säker frånkoppling drivsystem (F-DQ)') : undefined),
          datatype: tag?.datatype ?? (analog ? 'Int' : 'Bool'),
          safety,
          uses: tag ? usesOf(`tag:${tag.name}`) : usesOf(`addr:${address}`),
        };
        out.push(point);
      }
    }
  }
  // Tags with an I/Q address no module covers.
  for (const t of model.tags) {
    const a = parseAddr(t.address);
    if (!a || covered.some((c) => c.area === a.area && a.byte >= c.start && a.byte <= c.end)) continue;
    out.push(noModulePoint(t.address!, t.name, t.comment, t.datatype, usesOf(`tag:${t.name}`)));
  }
  if (!out.some((p) => p.noModule)) out.push(noModulePoint('%I30.0', 'Reserve_Sensor_B7', 'Tagg utan modul i hårdvarukonfigurationen (demo)', 'Bool', 0));
  return out;
}

function noModulePoint(address: string, symbol: string, comment: string | undefined, datatype: string, uses: number): IoPoint {
  const a = parseAddr(address);
  return {
    key: `addr:${address}`,
    channel: a?.bit ?? 0,
    direction: a?.area === 'Q' ? 'output' : 'input',
    signal: address.includes('W') ? 'analog' : 'digital',
    address,
    symbol,
    comment,
    datatype,
    safety: false,
    uses,
    noModule: true,
  };
}

function csvCell(v: unknown): string {
  const s = v === undefined || v === null ? '' : String(v);
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const csv = (rows: unknown[][]) => '﻿' + rows.map((r) => r.map(csvCell).join(';')).join('\r\n') + '\r\n';
const blobUrl = (content: string, type: string) => URL.createObjectURL(new Blob([content], { type }));

// ---------------------------------------------------------------- factory

export function createR1(d: R1Deps): { api: R1Api; publicCompliance: (machineId: string) => MachineCompliance | undefined; hasSbom: (machineId: string) => boolean } {
  let catalogue = [...BUILT_IN];
  const feed: FeedStatus = {
    builtInRecords: BUILT_IN.length,
    bundle: { version: '2026-11-30.1', createdAt: '2026-11-30T10:00:00Z', uploadedAt: '2026-12-01T07:12:00Z', records: 37, advisories: 1, keyId: 'demo-key-1' },
    advisories: 1,
  };
  /** Review history per machine + advisory; the last one is the current review. */
  const reviews = new Map<string, AdvisoryReview[]>();
  const compliance = new Map<string, MachineCompliance>();
  const checks: LoopCheck[] = [];
  const photoBlobs = new Map<string, Blob>();

  compliance.set('m1', {
    manufacturer: 'Demo Maskinbyggare AB',
    manufacturerAddress: 'Exempelgatan 1, 123 45 Exempelstad, Sverige',
    model: 'TB-1200 transportband',
    yearOfConstruction: 2026,
    contactEmail: 'service@example.com',
    contactPhone: '+46 00 000 00 00',
    ceMarked: true,
    doc: {
      directives: ['2006/42/EG Maskindirektivet', '2014/30/EU EMC-direktivet', '2014/35/EU Lågspänningsdirektivet'],
      standards: ['EN ISO 12100:2010', 'EN ISO 13849-1:2023', 'EN 60204-1:2018'],
      place: 'Exempelstad',
      date: '2026-10-01',
      signatoryRole: 'Verkställande direktör',
    },
    publicSbom: true,
  });
  compliance.set('m2', { manufacturer: 'Demo Maskinbyggare AB', model: 'PS-2 pumpstation', ceMarked: true });

  // ------------------------------------------------------------ lifecycle

  const reviewKey = (mid: string, aid: string) => `${mid}|${aid}`;

  function itemsOf(m: Machine): InstalledItem[] {
    const vid = d.latestVersionId(m.id);
    const model = vid ? d.model(vid) : undefined;
    if (!vid || !model) return [];
    return model.hardware.map((h) => {
      const record = matchRecord(catalogue, h.orderNumber);
      const advisories = advisoryHits(h).map((hit) => ({ ...hit, review: lastOf(reviews.get(reviewKey(m.id, hit.id))) }));
      return {
        machineId: m.id,
        machineName: m.name,
        versionId: vid,
        hardwareId: h.id,
        name: h.name,
        type: h.type,
        orderNumber: h.orderNumber,
        firmware: h.firmware,
        station: h.station,
        rack: h.rack,
        slot: h.slot,
        status: record?.status ?? 'unknown',
        record,
        advisories,
      };
    });
  }

  function base(items: InstalledItem[]): InstalledBase {
    const counts: InstalledBase['counts'] = { active: 0, 'phase-out': 0, discontinued: 0, 'end-of-support': 0, unknown: 0 };
    for (const i of items) counts[i.status]++;
    const openAdvisories = items.filter((i) => i.advisories.some((h) => h.match !== 'review' && !h.review)).length;
    return { items, counts, openAdvisories, feed: structuredClone(feed) };
  }

  function sbom(m: Machine): object {
    const vid = d.latestVersionId(m.id);
    const hw = (vid && d.model(vid)?.hardware) || [];
    return {
      bomFormat: 'CycloneDX',
      specVersion: '1.5',
      serialNumber: `urn:uuid:00000000-0000-4000-8000-${m.id.padStart(12, '0')}`,
      version: 1,
      metadata: { timestamp: new Date().toISOString(), component: { type: 'device', name: m.name, ...(m.serial ? { version: m.serial } : {}) } },
      components: hw.map((h) => ({
        type: 'device',
        'bom-ref': h.id,
        name: h.name,
        ...(h.firmware ? { version: h.firmware } : {}),
        properties: [
          ...(h.orderNumber ? [{ name: 'tagzon:orderNumber', value: h.orderNumber }] : []),
          ...(h.station ? [{ name: 'tagzon:station', value: h.station }] : []),
          ...(h.rack !== undefined ? [{ name: 'tagzon:rack', value: String(h.rack) }] : []),
          ...(h.slot !== undefined ? [{ name: 'tagzon:slot', value: String(h.slot) }] : []),
        ],
      })),
    };
  }

  const machine = (id: string) => {
    const m = d.machines.find((x) => x.id === id);
    if (!m) throw d.notFound('machine');
    return m;
  };

  // ------------------------------------------------------------ loop checks

  function ioOf(versionId: string): IoPoint[] {
    const model = d.model(versionId);
    if (!model) throw d.notFound('version');
    return buildIo(model);
  }

  function withCounts(c: LoopCheck): LoopCheck {
    const latest = new Map<string, LoopPointResult>();
    for (const r of c.results) latest.set(r.key, r);
    const counts = { total: c.pointKeys.length, ok: 0, nok: 0, na: 0, open: 0 };
    for (const k of c.pointKeys) counts[latest.get(k)?.result ?? 'open']++;
    return structuredClone({ ...c, counts });
  }

  const check = (id: string) => {
    const c = checks.find((x) => x.id === id);
    if (!c) throw d.notFound('loop check');
    return c;
  };

  function protocolCsv(c: LoopCheck): string {
    const points = new Map(ioOf(c.versionId).map((p) => [p.key, p]));
    const latest = new Map<string, LoopPointResult>();
    for (const r of c.results) latest.set(r.key, r);
    return csv([
      ['key', 'address', 'symbol', 'module', 'result', 'note', 'checkedBy', 'witness', 'at', 'photos'],
      ...c.pointKeys.map((k) => {
        const r = latest.get(k);
        const p = points.get(k);
        return [k, r?.address ?? p?.address, r?.symbol ?? p?.symbol, p?.moduleName, r?.result ?? 'open', r?.note, r?.checkedByName, r?.witnessName, r?.at, r?.photos.length ?? 0];
      }),
    ]);
  }

  function complete(c: LoopCheck, by: string, at: string): void {
    const date = at.slice(0, 10);
    const content = protocolCsv(c);
    const doc = d.addDoc(
      c.machineId,
      { title: `Loop check ${c.title} ${date}`, category: 'loop-check', visibility: 'internal', fileName: `loop-check-${date}.csv`, contentType: 'text/csv', bytes: content.length, createdAt: at },
      new Blob([content], { type: 'text/csv' }),
    );
    const entryId = crypto.randomUUID();
    const counts = withCounts(c).counts;
    d.saveEntryAs(
      entryId,
      {
        machineId: c.machineId,
        versionId: c.versionId,
        type: 'inspection',
        status: 'closed',
        title: `Slingprov: ${c.title}`,
        body: `OK ${counts.ok}, NOK ${counts.nok}, ej aktuell ${counts.na}, öppna ${counts.open} av ${counts.total}.`,
        occurredAt: at,
        links: [{ kind: 'document', ref: doc.id, label: doc.title }],
      },
      { displayName: by },
      at,
    );
    c.status = 'completed';
    c.completedAt = at;
    c.protocolDocumentId = doc.id;
    c.logbookEntryId = entryId;
  }

  // Seed: a completed check on m1 v1 and one in progress on m1 v2.
  {
    const v1 = 'm1-v1';
    const v2 = 'm1-v2';
    if (d.model(v1) && d.model(v2)) {
      const pts1 = ioOf(v1).filter((p) => !p.safety);
      const done: LoopCheck = {
        id: 'lc1',
        machineId: 'm1',
        versionId: v1,
        title: 'Överlämning efter migrering',
        status: 'in-progress',
        createdByName: 'Tekniker (demo)',
        createdAt: '2026-10-02T06:30:00Z',
        pointKeys: pts1.map((p) => p.key),
        results: [],
        counts: { total: 0, ok: 0, nok: 0, na: 0, open: 0 },
      };
      pts1.forEach((p, i) => {
        if (p.address === '%I1.7') return; // left open
        const result = p.address === '%I0.5' || p.address === '%Q4.2' ? 'nok' : !p.symbol && i % 5 === 0 ? 'na' : 'ok';
        done.results.push({
          key: p.key,
          result,
          note: result === 'nok' ? (p.address === '%Q4.2' ? 'Ventilen öppnar inte, spole kontrolleras' : 'Kontaktglapp i plint X2:14') : undefined,
          photos: [],
          checkedByName: 'Tekniker B',
          witnessName: 'Elektriker C',
          at: new Date(Date.parse('2026-10-02T07:00:00Z') + i * 90_000).toISOString(),
          symbol: p.symbol,
          address: p.address,
        });
      });
      checks.push(done);
      complete(done, 'Tekniker (demo)', '2026-10-02T09:10:00Z');

      const pts2 = ioOf(v2).filter((p) => !p.safety);
      const running: LoopCheck = {
        id: 'lc2',
        machineId: 'm1',
        versionId: v2,
        title: 'Efter idrifttagning – omkontroll',
        status: 'in-progress',
        createdByName: 'Tekniker (demo)',
        createdAt: '2026-12-07T06:45:00Z',
        pointKeys: pts2.filter((p) => p.symbol).map((p) => p.key),
        results: [],
        counts: { total: 0, ok: 0, nok: 0, na: 0, open: 0 },
      };
      const sample = pts2.filter((p) => p.symbol).slice(0, 7);
      sample.forEach((p, i) => {
        const result = i === 3 ? 'nok' : i === 5 ? 'na' : 'ok';
        running.results.push({
          key: p.key,
          result,
          note: result === 'nok' ? 'Återkoppling kommer inte in, kontrollera kabel' : undefined,
          photos: [],
          checkedByName: 'Tekniker B',
          witnessName: 'Tekniker (demo)',
          at: new Date(Date.parse('2026-12-07T07:00:00Z') + i * 120_000).toISOString(),
          symbol: p.symbol,
          address: p.address,
        });
      });
      checks.push(running);
    }
  }

  // ------------------------------------------------------------ routes

  const api: R1Api = {
    async lifecycle() {
      await d.delay();
      d.needUser();
      return base(d.machines.flatMap(itemsOf));
    },
    async machineLifecycle(mid) {
      await d.delay();
      d.needUser();
      return base(itemsOf(machine(mid)));
    },
    async reviewAdvisory(mid, aid, input) {
      await d.delay();
      const u = d.needAdmin();
      const m = machine(mid);
      if (!itemsOf(m).some((i) => i.advisories.some((h) => h.id === aid))) throw d.notFound('advisory hit');
      if (!['not-applicable', 'mitigated', 'accepted', 'fixed'].includes(input.state)) throw bad('state');
      const review: AdvisoryReview = { state: input.state, note: input.note ?? '', byName: u.displayName, at: new Date().toISOString() };
      const k = reviewKey(mid, aid);
      reviews.set(k, [...(reviews.get(k) ?? []), review]);
      d.audit(u.displayName, 'advisory.review', 'machine', mid, `${aid}: ${review.state}`);
      return review;
    },
    lifecycleDigestUrl() {
      return '';
    },
    sbomUrl(mid) {
      const m = d.machines.find((x) => x.id === mid);
      return m ? blobUrl(JSON.stringify(sbom(m), null, 2), 'application/vnd.cyclonedx+json') : '';
    },
    async feedStatus() {
      await d.delay();
      d.needUser();
      return structuredClone(feed);
    },
    async uploadFeed(bundleBlob, _name, signature, onProgress) {
      const u = d.needAdmin();
      for (let i = 1; i <= 4; i++) {
        await d.delay(60);
        onProgress?.(i / 4);
      }
      let bundle: { format?: string; version?: string; createdAt?: string; catalogue?: CatalogueRecord[]; advisories?: unknown[] };
      try {
        bundle = JSON.parse(await bundleBlob.text());
      } catch {
        throw bad('bundle is not JSON');
      }
      if (bundle.format !== 'tagzon-feed/1' && bundle.format !== 'technician-feed/1') throw bad('unknown bundle format (expected tagzon-feed/1)');
      if (!/^[A-Za-z0-9+/]{40,}={0,2}$/.test(signature.trim())) throw bad('signature does not verify against any configured key');
      if (!bundle.version || (feed.bundle && bundle.version <= feed.bundle.version)) throw new ApiRequestError(409, 'conflict', `version must be newer than ${feed.bundle?.version}`);
      const records = Array.isArray(bundle.catalogue) ? bundle.catalogue : [];
      const advisories = Array.isArray(bundle.advisories) ? bundle.advisories.length : 0;
      catalogue = [...records, ...BUILT_IN];
      feed.bundle = { version: bundle.version, createdAt: bundle.createdAt ?? new Date().toISOString(), uploadedAt: new Date().toISOString(), records: records.length, advisories, keyId: 'demo-key-1' };
      feed.advisories = Math.max(1, advisories);
      d.audit(u.displayName, 'lifecycle.feed', 'feed', bundle.version, `feed ${bundle.version}: ${records.length} records, ${advisories} advisories`);
      return structuredClone(feed);
    },

    async ioList(vid) {
      await d.delay();
      d.needUser();
      return ioOf(vid);
    },
    // the demo mode has no Excel writer: the button is hidden
    ioXlsxUrl: () => '',
    loopProtocolXlsxUrl: () => '',
    ioCsvUrl(vid) {
      const model = d.model(vid);
      if (!model) return '';
      return blobUrl(
        csv([
          ['station', 'rack', 'slot', 'subslot', 'channel', 'module', 'orderNumber', 'direction', 'signal', 'address', 'symbol', 'comment', 'datatype', 'safety', 'uses', 'noModule'],
          ...buildIo(model).map((p) => [p.station, p.rack, p.slot, p.subslot, p.channel, p.moduleName, p.moduleOrderNumber, p.direction, p.signal, p.address, p.symbol, p.comment, p.datatype, p.safety ? 'F' : '', p.uses, p.noModule ? 'x' : '']),
        ]),
        'text/csv',
      );
    },
    async listLoopChecks(mid) {
      await d.delay();
      d.needUser();
      return checks
        .filter((c) => c.machineId === mid)
        .map(withCounts)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
    async createLoopCheck(mid, input) {
      await d.delay();
      const u = d.needUser();
      machine(mid);
      if (d.versionMachine(input.versionId) !== mid) throw bad('versionId does not belong to this machine');
      if (!input.title?.trim()) throw bad('title is required');
      const points = ioOf(input.versionId);
      const allowed = new Set(points.filter((p) => !p.safety).map((p) => p.key));
      let keys: string[];
      if (input.pointKeys) {
        if (input.pointKeys.some((k) => !allowed.has(k))) throw bad('pointKeys: unknown or safety point');
        keys = [...new Set(input.pointKeys)];
      } else if (input.recheckOf) {
        const prev = withCounts(check(input.recheckOf));
        const latest = new Map(prev.results.map((r) => [r.key, r.result]));
        keys = prev.pointKeys.filter((k) => allowed.has(k) && (latest.get(k) ?? 'nok') === 'nok');
      } else keys = [...allowed];
      if (keys.length === 0) throw bad('no points chosen');
      const c: LoopCheck = {
        id: `lc${checks.length + 1}-${Math.random().toString(36).slice(2, 6)}`,
        machineId: mid,
        versionId: input.versionId,
        title: input.title.trim(),
        status: 'in-progress',
        createdByName: u.displayName,
        createdAt: new Date().toISOString(),
        pointKeys: keys,
        results: [],
        counts: { total: 0, ok: 0, nok: 0, na: 0, open: 0 },
      };
      checks.push(c);
      d.audit(u.displayName, 'loopcheck.create', 'loop-check', c.id, `${c.title} (${keys.length} points)`);
      return withCounts(c);
    },
    async getLoopCheck(id) {
      await d.delay();
      d.needUser();
      return withCounts(check(id));
    },
    async saveLoopPoint(id, key, input) {
      await d.delay(200);
      const u = d.needUser();
      const c = check(id);
      if (c.status === 'completed') throw new ApiRequestError(409, 'conflict', 'loop check is completed');
      if (!c.pointKeys.includes(key)) throw d.notFound('point');
      if (!['ok', 'nok', 'na'].includes(input.result)) throw bad('result');
      if (input.result !== 'na' && (!input.checkedByName?.trim() || !input.witnessName?.trim())) throw bad('checkedByName and witnessName are required');
      const p = ioOf(c.versionId).find((x) => x.key === key);
      const prevPhotos = [...c.results].reverse().find((r) => r.key === key)?.photos ?? [];
      c.results.push({
        key,
        result: input.result,
        note: input.note?.trim() || undefined,
        photos: [...prevPhotos],
        checkedByName: input.checkedByName.trim(),
        witnessName: input.witnessName.trim(),
        at: new Date().toISOString(),
        symbol: p?.symbol,
        address: p?.address ?? key,
      });
      void u;
      return withCounts(c);
    },
    async uploadLoopPhoto(id, key, file, _name, onProgress) {
      d.needUser();
      const c = check(id);
      if (c.status === 'completed') throw new ApiRequestError(409, 'conflict', 'loop check is completed');
      for (let i = 1; i <= 4; i++) {
        await d.delay(60);
        onProgress?.(i / 4);
      }
      const photoId = `lp${photoBlobs.size + 1}`;
      photoBlobs.set(photoId, file);
      const last = [...c.results].reverse().find((r) => r.key === key);
      if (last) last.photos.push(photoId);
      return { id: photoId };
    },
    loopPhotoUrl(photoId) {
      const b = photoBlobs.get(photoId);
      return b ? URL.createObjectURL(b) : '';
    },
    async loopPointHistory(id, key) {
      await d.delay(80);
      d.needUser();
      return structuredClone(check(id).results.filter((r) => r.key === key));
    },
    async completeLoopCheck(id) {
      await d.delay(300);
      const u = d.needUser();
      const c = check(id);
      if (c.status === 'completed') throw new ApiRequestError(409, 'conflict', 'already completed');
      complete(c, u.displayName, new Date().toISOString());
      d.audit(u.displayName, 'loopcheck.complete', 'loop-check', c.id, c.title);
      return withCounts(c);
    },
    loopProtocolCsvUrl(id) {
      const c = checks.find((x) => x.id === id);
      return c ? blobUrl(protocolCsv(c), 'text/csv') : '';
    },

    async getCompliance(mid) {
      await d.delay();
      d.needUser();
      machine(mid);
      return structuredClone(compliance.get(mid) ?? {});
    },
    async putCompliance(mid, c) {
      await d.delay();
      const u = d.needAdmin();
      machine(mid);
      if (c.yearOfConstruction !== undefined && (!Number.isInteger(c.yearOfConstruction) || c.yearOfConstruction < 1900 || c.yearOfConstruction > 2100)) throw bad('yearOfConstruction');
      compliance.set(mid, structuredClone(c));
      d.audit(u.displayName, 'compliance.update', 'machine', mid, 'compliance data updated');
      return structuredClone(c);
    },
    compliancePackUrl(mid) {
      const m = d.machines.find((x) => x.id === mid);
      if (!m) return '';
      const docs = d.latestDocsOf(mid).filter((x) => x.visibility === 'public');
      return blobUrl(
        JSON.stringify(
          {
            note: 'DEMO: the real route returns a zip (compliance.json, public documents, sbom.json, manifest.json).',
            'compliance.json': compliance.get(mid) ?? {},
            documents: docs.map((x) => ({ title: x.title, fileName: x.fileName, version: x.version, sha256: x.sha256 })),
            'sbom.json': sbom(m),
          },
          null,
          2,
        ),
        'application/json',
      );
    },
    async bulkCreateMachines(rows, template) {
      await d.delay(250);
      const u = d.needAdmin();
      if (!Array.isArray(rows) || rows.length === 0) throw bad('rows is empty');
      const seen = new Set(d.machines.map((m) => m.serial?.toLowerCase()).filter(Boolean));
      for (const r of rows) {
        if (!r.name?.trim() || !r.serial?.trim()) throw bad('every row needs name and serial');
        const k = r.serial.trim().toLowerCase();
        if (seen.has(k)) throw new ApiRequestError(409, 'conflict', `duplicate serial: ${r.serial}`);
        seen.add(k);
      }
      if (template) machine(template);
      const created = rows.map((r) => d.createMachine({ name: r.name.trim(), serial: r.serial.trim(), site: r.site?.trim() || undefined, line: r.line?.trim() || undefined }));
      if (template) {
        const c = compliance.get(template);
        const pub = d.latestDocsOf(template).filter((x) => x.visibility === 'public');
        for (const m of created) {
          if (c) compliance.set(m.id, structuredClone(c));
          for (const doc of pub) {
            const { title, category, visibility, fileName, contentType, bytes } = doc;
            d.addDoc(m.id, { title, category, visibility, fileName, contentType, bytes, createdAt: new Date().toISOString() });
          }
        }
      }
      d.audit(u.displayName, 'machine.bulk', 'machine', undefined, `${created.length} machines${template ? ` from template ${template}` : ''}`);
      return created;
    },
    labelsUrl(ids) {
      const ms = ids.map((id) => d.machines.find((m) => m.id === id)).filter((m): m is Machine => !!m);
      // 3 x 4 labels of 50 x 60 mm per A4 area; more ids make the sheet taller.
      const cols = 3;
      const rowsN = Math.max(4, Math.ceil(ms.length / cols));
      const w = 210;
      const h = Math.max(297, rowsN * 62 + 20);
      const cells = ms
        .map((m, i) => {
          const x = 15 + (i % cols) * 62;
          const y = 15 + Math.floor(i / cols) * 62;
          return `<g transform="translate(${x} ${y})"><rect width="50" height="60" fill="none" stroke="#000" stroke-width="0.3"/><text x="45" y="5" font-size="3" font-family="sans-serif" text-anchor="end">info</text><image href="${d.fakeQr(m)}" x="0" y="0" width="50" height="60"/></g>`;
        })
        .join('');
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}mm" height="${h}mm" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="#fff"/>${cells}</svg>`;
      return blobUrl(svg, 'image/svg+xml');
    },
    publicSbomUrl(slug) {
      const m = d.machines.find((x) => x.publicSlug === slug);
      if (!m || !compliance.get(m.id)?.publicSbom || !d.latestVersionId(m.id)) return '';
      return blobUrl(JSON.stringify(sbom(m), null, 2), 'application/vnd.cyclonedx+json');
    },
  };

  return { api, publicCompliance: (mid) => compliance.get(mid), hasSbom: (mid) => !!compliance.get(mid)?.publicSbom && !!d.latestVersionId(mid) };
}
