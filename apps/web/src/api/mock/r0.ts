/**
 * Mock of the R0 routes: users, logbook (revisions, photos, acknowledgements, conflicts),
 * audit hash chain and export. Demo data uses generic names only.
 */
import type {
  AuditEvent,
  EntryInput,
  EntryLink,
  EntryPhoto,
  EntryType,
  LogbookEntry,
  LogbookRevision,
  Machine,
  ProgramModel,
  SaveEntryResponse,
  User,
  UserWithStatus,
} from '@technician/api-contract';
import { ApiRequestError, type Api } from '../client';
import * as an from './analysis';

interface Deps {
  users: Record<string, { password: string; user: UserWithStatus }>;
  machines: Machine[];
  needUser: () => User;
  needAdmin: () => User;
  currentUser: () => User | null;
  publicUser: (u: UserWithStatus) => User;
  delay: (ms?: number) => Promise<unknown>;
  notFound: (what: string) => ApiRequestError;
  latestVersionId: (machineId: string) => string | undefined;
  versionMachine: (versionId: string) => string | undefined;
  model: (versionId: string) => ProgramModel | undefined;
  hashOf: (s: string) => string;
}

type R0Api = Pick<
  Api,
  | 'listUsers'
  | 'createUser'
  | 'updateUser'
  | 'updateMe'
  | 'listLogbook'
  | 'listOpenEntries'
  | 'getEntry'
  | 'entryRevisions'
  | 'saveEntry'
  | 'uploadEntryPhoto'
  | 'logbookPhotoUrl'
  | 'acknowledgeEntry'
  | 'logbookLinkCounts'
  | 'listAudit'
  | 'verifyAudit'
  | 'exportUrl'
>;

interface StoredEntry {
  id: string;
  machineId: string;
  versionId?: string;
  authorName: string;
  createdAt: string;
  revisions: LogbookRevision[];
  photos: EntryPhoto[];
  acknowledgements: LogbookEntry['acknowledgements'];
}

const TYPES: EntryType[] = ['fault', 'fix', 'change', 'inspection', 'handover', 'note'];
const bad = (msg: string) => new ApiRequestError(400, 'bad-request', msg);

/** Placeholder "photo" for the seeded entries (the mock has no real images). */
function placeholderPhoto(caption: string, hue: number): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300"><rect width="400" height="300" fill="hsl(${hue},25%,32%)"/><rect x="120" y="70" width="160" height="120" rx="10" fill="hsl(${hue},20%,55%)"/><circle cx="200" cy="130" r="34" fill="hsl(${hue},15%,75%)"/><text x="200" y="250" font-family="sans-serif" font-size="20" fill="#fff" text-anchor="middle">${caption.replace(/[<&>]/g, '')}</text><text x="200" y="278" font-family="sans-serif" font-size="12" fill="#ddd" text-anchor="middle">DEMO</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function createR0(d: Deps): {
  api: R0Api;
  audit: (userName: string, action: string, objectType: string, objectId: string | undefined, summary: string, at?: string) => void;
  /** Save an entry as a given author (used by the R1 mock for loop-check protocol entries). */
  saveEntryAs: (id: string, input: EntryInput, user: Pick<User, 'displayName'>, at?: string) => SaveEntryResponse;
} {
  const entries = new Map<string, StoredEntry>();
  const photoBlobs = new Map<string, Blob>();
  const photoUrls = new Map<string, string>();
  const events: AuditEvent[] = [];

  // ------------------------------------------------------------ audit chain

  const canonical = (e: Omit<AuditEvent, 'hash' | 'prevHash'>) =>
    JSON.stringify({ seq: e.seq, at: e.at, userName: e.userName, action: e.action, objectType: e.objectType, objectId: e.objectId ?? null, summary: e.summary });

  function audit(userName: string, action: string, objectType: string, objectId: string | undefined, summary: string, at = new Date().toISOString()) {
    const prevHash = events[events.length - 1]?.hash ?? '0'.repeat(64);
    const base = { seq: events.length + 1, at, userName, action, objectType, objectId, summary };
    events.push({ ...base, prevHash, hash: d.hashOf(prevHash + canonical(base)) });
  }

  // ------------------------------------------------------------ logbook helpers

  const latestRev = (s: StoredEntry) => s.revisions[s.revisions.length - 1]!;
  const blockOf = (l: EntryLink) => (l.kind === 'block' ? l.ref : l.kind === 'network' ? l.ref.split('#')[0]! : undefined);

  const diffCache = new Map<string, Set<string>>();
  function changedBlocks(fromVersion: string, toVersion: string): Set<string> {
    const key = `${fromVersion}>${toVersion}`;
    let set = diffCache.get(key);
    if (!set) {
      const a = d.model(toVersion);
      const b = d.model(fromVersion);
      set = new Set(a && b ? an.diffBlocks(a, b).filter((x) => x.status === 'changed' || x.status === 'removed').map((x) => x.blockId) : []);
      diffCache.set(key, set);
    }
    return set;
  }

  function out(s: StoredEntry): LogbookEntry {
    const r = latestRev(s);
    const latest = d.latestVersionId(s.machineId);
    const changed = s.versionId && latest && s.versionId !== latest ? changedBlocks(s.versionId, latest) : new Set<string>();
    const changedSince = [...new Set(r.links.map(blockOf).filter((b): b is string => !!b && changed.has(b)))];
    return {
      id: s.id,
      machineId: s.machineId,
      type: r.type,
      status: r.status,
      title: r.title,
      body: r.body,
      occurredAt: r.occurredAt,
      downtimeMinutes: r.downtimeMinutes,
      safety: r.safety,
      links: structuredClone(r.links),
      versionId: s.versionId,
      revision: r.revision,
      authorName: s.authorName,
      createdAt: s.createdAt,
      updatedAt: r.createdAt,
      updatedByName: r.authorName,
      photos: [...s.photos],
      acknowledgements: [...s.acknowledgements],
      changedSince,
    };
  }

  function sameContent(r: LogbookRevision, n: Omit<LogbookRevision, 'revision' | 'authorName' | 'createdAt' | 'conflict'>): boolean {
    return (
      r.type === n.type &&
      r.status === n.status &&
      r.title === n.title &&
      r.body === n.body &&
      r.occurredAt === n.occurredAt &&
      (r.downtimeMinutes ?? null) === (n.downtimeMinutes ?? null) &&
      r.safety === n.safety &&
      JSON.stringify(r.links) === JSON.stringify(n.links)
    );
  }

  function save(id: string, input: EntryInput, user: Pick<User, 'displayName'>, at = new Date().toISOString()): SaveEntryResponse {
    if (!input.title?.trim()) throw bad('title is required');
    if (!TYPES.includes(input.type)) throw bad('unknown type');
    if (!d.machines.some((m) => m.id === input.machineId)) throw d.notFound('machine');
    if (input.downtimeMinutes !== undefined && (input.downtimeMinutes < 0 || !Number.isFinite(input.downtimeMinutes))) throw bad('downtimeMinutes');
    const existing = entries.get(id);
    if (existing && existing.machineId !== input.machineId) throw bad('entry belongs to another machine');
    const prev = existing ? latestRev(existing) : undefined;
    const content = {
      type: input.type,
      status: input.status ?? prev?.status ?? (input.type === 'fault' || input.type === 'handover' ? 'open' : 'closed'),
      title: input.title.trim(),
      body: input.body ?? '',
      occurredAt: input.occurredAt ?? prev?.occurredAt ?? at,
      downtimeMinutes: input.downtimeMinutes,
      safety: input.safety ?? false,
      links: input.links ?? [],
    } as const;
    if (!existing) {
      const s: StoredEntry = {
        id,
        machineId: input.machineId,
        versionId: input.versionId,
        authorName: user.displayName,
        createdAt: at,
        revisions: [{ ...content, links: [...content.links], revision: 1, authorName: user.displayName, createdAt: at, conflict: false }],
        photos: [],
        acknowledgements: [],
      };
      entries.set(id, s);
      audit(user.displayName, 'logbook.save', 'logbook-entry', id, `created "${content.title}"`, at);
      return out(s);
    }
    if (sameContent(prev!, content)) return out(existing);
    const conflict = input.baseRevision !== undefined && input.baseRevision < prev!.revision;
    existing.revisions.push({ ...content, links: [...content.links], revision: prev!.revision + 1, authorName: user.displayName, createdAt: at, conflict });
    audit(user.displayName, 'logbook.save', 'logbook-entry', id, `revision ${prev!.revision + 1} of "${content.title}"${conflict ? ' (parallel edit)' : ''}`, at);
    return { ...out(existing), ...(conflict ? { conflict: true } : {}) };
  }

  // ------------------------------------------------------------ seed

  const seedAudit: [string, string, string, string | undefined, string, string][] = [
    ['Admin (demo)', 'machine.create', 'machine', 'm1', 'Transportband TB-01', '2026-09-02T08:00:00Z'],
    ['Admin (demo)', 'user.create', 'user', 'u3', 'skift.b (technician)', '2026-09-15T06:00:00Z'],
    ['Admin (demo)', 'user.create', 'user', 'u4', 'el.c (technician)', '2026-09-15T06:10:00Z'],
    ['Admin (demo)', 'user.create', 'user', 'u5', 'konsult (technician)', '2026-09-20T07:00:00Z'],
    ['Admin (demo)', 'version.upload', 'version', 'm1-v1', 'Transportband TB-01 #1 Överlämning efter migrering', '2026-10-01T13:20:00Z'],
    ['Admin (demo)', 'document.upload', 'document', 'd1', 'Bruksanvisning transportband v1', '2026-10-01T13:30:00Z'],
    ['Admin (demo)', 'document.upload', 'document', 'd3', 'Elschema v1', '2026-10-01T13:32:00Z'],
    ['Admin (demo)', 'machine.create', 'machine', 'm2', 'Pumpstation PS-2', '2026-10-14T08:00:00Z'],
    ['Admin (demo)', 'version.upload', 'version', 'm1-v2', 'Transportband TB-01 #2 Efter idrifttagning', '2026-11-12T09:45:00Z'],
    ['Admin (demo)', 'user.update', 'user', 'u5', 'konsult disabled', '2026-11-20T15:00:00Z'],
  ];

  type SeedRev = Partial<Omit<LogbookRevision, 'revision'>> & { by: string; at: string; baseRevision?: number };
  const pending: { at: string; run: () => void }[] = seedAudit.map(([u, a, o, id, s, at]) => ({ at, run: () => audit(u, a, o, id, s, at) }));
  function seed(id: string, machineId: string, versionId: string | undefined, first: Omit<EntryInput, 'machineId' | 'versionId'>, by: string, at: string, more: SeedRev[] = [], extra: Partial<StoredEntry> = {}) {
    pending.push({
      at,
      run: () => {
        save(id, { ...first, machineId, versionId }, { displayName: by }, at);
        Object.assign(entries.get(id)!, extra);
      },
    });
    for (const r of more)
      pending.push({
        at: r.at,
        run: () => {
          const cur = latestRev(entries.get(id)!);
          const { by: who, at: when, baseRevision, ...patch } = r;
          save(id, { machineId, versionId, ...cur, ...patch, baseRevision: baseRevision ?? cur.revision }, { displayName: who }, when);
        },
      });
  }
  const photo = (id: string, caption: string, hue: number, createdAt: string): EntryPhoto => {
    photoUrls.set(id, placeholderPhoto(caption, hue));
    return { id, fileName: `${caption.toLowerCase().replace(/\W+/g, '-')}.jpg`, contentType: 'image/jpeg', bytes: 1_800_000, createdAt };
  };

  seed(
    'e0a1c3f2-1111-4a1e-9a01-000000000001',
    'm1',
    'm1-v1',
    {
      type: 'fault',
      title: 'Skyddsdörr löser ut under drift',
      body: 'Bandet stannade tre gånger under eftermiddagen. F-DI kanal 1 (skyddsdörr) blinkar rött, dörren var stängd. Kvittering i panelen fungerar, men felet återkommer efter 10–20 minuter.',
      occurredAt: '2026-10-20T13:40:00Z',
      downtimeMinutes: 50,
      safety: true,
      links: [
        { kind: 'tag', ref: 'tag:Guard_Closed', label: 'Guard_Closed (%I1.1)', versionId: 'm1-v1' },
        { kind: 'hardware', ref: 'hw6', label: 'F-DI 8x24VDC HF · ET200SP_1 plats 1', versionId: 'm1-v1' },
        { kind: 'block', ref: 'FB100', label: 'FB100 F_Main', versionId: 'm1-v1' },
      ],
    },
    'Tekniker B',
    '2026-10-20T13:55:00Z',
    [
      {
        by: 'Elektriker C',
        at: '2026-10-21T08:30:00Z',
        status: 'closed',
        body: 'Bandet stannade tre gånger under eftermiddagen. F-DI kanal 1 (skyddsdörr) blinkar rött, dörren var stängd.\n\nOrsak: glappkontakt i dörrbrytarens kontaktdon. Kontaktdonet bytt, dörren provad 5 gånger, säkerhetsfunktionen fungerar.',
      },
    ],
    { photos: [photo('p1', 'Kontaktdon dörrbrytare', 20, '2026-10-21T08:25:00Z'), photo('p2', 'F-DI modul', 210, '2026-10-20T13:50:00Z')] },
  );
  seed(
    'e0a1c3f2-2222-4a1e-9a01-000000000002',
    'm1',
    'm1-v1',
    {
      type: 'fix',
      title: 'Bytt kontaktor K1, återkopplingstiden för kort',
      body: 'Kontaktorn gav sen återkoppling (över 2 s) vid kall start och motorfelet löste ut. Ny kontaktor monterad. Övervakningstiden bör höjas till 3 s i nästa programversion.',
      occurredAt: '2026-10-22T09:15:00Z',
      downtimeMinutes: 30,
      links: [
        { kind: 'network', ref: 'FB10#2', label: 'FB10 Motor_FB · NW 2', versionId: 'm1-v1' },
        { kind: 'tag', ref: 'tag:Motor1_Feedback', label: 'Motor1_Feedback (%I0.3)', versionId: 'm1-v1' },
      ],
    },
    'Elektriker C',
    '2026-10-22T09:40:00Z',
  );
  seed(
    'e0a1c3f2-3333-4a1e-9a01-000000000003',
    'm1',
    'm1-v2',
    {
      type: 'change',
      title: 'Programversion 2: drifttidsräknare och 3 s övervakning',
      body: 'Laddat ny version efter idrifttagningen. Motor_FB har fått drifttidsräknare och övervakningstiden är 3 s. Nytt nätverk 8 i OB1 för skalning.',
      occurredAt: '2026-11-12T10:05:00Z',
      links: [
        { kind: 'block', ref: 'FB10', label: 'FB10 Motor_FB', versionId: 'm1-v2' },
        { kind: 'network', ref: 'OB1#8', label: 'OB1 Main · NW 8', versionId: 'm1-v2' },
      ],
    },
    'Admin (demo)',
    '2026-11-12T10:10:00Z',
  );
  seed(
    'e0a1c3f2-4444-4a1e-9a01-000000000004',
    'm1',
    'm1-v2',
    {
      type: 'inspection',
      title: 'Månadskontroll nödstopp och skyddsdörr',
      body: 'Nödstopp S1 och S2 provade, skyddsdörren provad. Säker frånkoppling av drivet bekräftad. Allt OK.',
      occurredAt: '2026-11-28T07:30:00Z',
      downtimeMinutes: 15,
      safety: true,
      links: [
        { kind: 'tag', ref: 'tag:EStop_OK', label: 'EStop_OK (%I0.2)', versionId: 'm1-v2' },
        { kind: 'network', ref: 'FB100#1', label: 'FB100 F_Main · NW 1', versionId: 'm1-v2' },
      ],
    },
    'Tekniker (demo)',
    '2026-11-28T07:50:00Z',
  );
  seed(
    'e0a1c3f2-7777-4a1e-9a01-000000000007',
    'm1',
    'm1-v2',
    {
      type: 'note',
      title: 'Reservdelar för transportbandet',
      body: 'Reservkontaktor och dörrbrytare finns i förrådet, hylla B3. Artikelnummer står i elschemat, sida 12.',
      occurredAt: '2026-11-30T12:00:00Z',
      links: [
        { kind: 'document', ref: 'd3', label: 'Elschema' },
        { kind: 'hardware', ref: 'hw4', label: 'DQ 32x24VDC/0.5A HF · PLC_1 plats 3', versionId: 'm1-v2' },
      ],
    },
    'Elektriker C',
    '2026-11-30T12:05:00Z',
  );
  seed(
    'e0a1c3f2-5555-4a1e-9a01-000000000005',
    'm1',
    'm1-v2',
    {
      type: 'fault',
      title: 'Nivåvakt ger falsklarm',
      body: 'Nivålarm vid påfyllning trots att tanken är halvfull. Inloppsventilen stänger och bandet väntar.',
      occurredAt: '2026-12-07T19:20:00Z',
      downtimeMinutes: 10,
      links: [
        { kind: 'tag', ref: 'tag:Level_High', label: 'Level_High (%I1.0)', versionId: 'm1-v2' },
        { kind: 'network', ref: 'OB1#6', label: 'OB1 Main · NW 6', versionId: 'm1-v2' },
      ],
    },
    'Tekniker B',
    '2026-12-07T19:30:00Z',
    [
      { by: 'Tekniker (demo)', at: '2026-12-07T20:10:00Z', title: 'Nivåvakt ger falsklarm vid påfyllning' },
      {
        by: 'Elektriker C',
        at: '2026-12-07T20:12:00Z',
        baseRevision: 1,
        title: 'Nivåvakt ger falsklarm',
        body: 'Nivålarm vid påfyllning trots att tanken är halvfull. Inloppsventilen stänger och bandet väntar.\n\nMisstänker kondens i nivåvaktens kontakt. Kontrollera vid nästa stopp.',
      },
    ],
  );
  seed(
    'e0a1c3f2-6666-4a1e-9a01-000000000006',
    'm1',
    'm1-v2',
    {
      type: 'handover',
      title: 'Överlämning kväll → natt',
      body: 'Bandet går på 80 % hastighet tills nivåvakten är kontrollerad (se felinlägget). Reservkontaktor ligger i förrådet, hylla B3. Inga öppna säkerhetsfel.',
      occurredAt: '2026-12-07T21:55:00Z',
      links: [{ kind: 'block', ref: 'FC20', label: 'FC20 Scale_Speed', versionId: 'm1-v2' }],
    },
    'Tekniker B',
    '2026-12-07T21:58:00Z',
    [],
    { acknowledgements: [{ userName: 'Elektriker C', at: '2026-12-07T22:05:00Z' }] },
  );
  seed(
    'e0a1c3f2-8888-4a1e-9a01-000000000008',
    'm2',
    undefined,
    {
      type: 'fault',
      title: 'Pump P2 låter onormalt',
      body: 'Skrapande ljud från pump P2 vid full last. Temperaturen på lagret normal.',
      occurredAt: '2026-12-08T03:10:00Z',
      links: [],
    },
    'Elektriker C',
    '2026-12-08T03:15:00Z',
  );
  seed(
    'e0a1c3f2-9999-4a1e-9a01-000000000009',
    'm2',
    undefined,
    {
      type: 'handover',
      title: 'Överlämning natt → dag',
      body: 'P2 körs bara vid behov tills lagret är kontrollerat; P1 tar grundlasten. Vibrationsmätare ligger i verkstaden.',
      occurredAt: '2026-12-08T05:50:00Z',
      links: [{ kind: 'document', ref: 'd5', label: 'Bruksanvisning pump' }],
    },
    'Elektriker C',
    '2026-12-08T05:52:00Z',
  );
  pending.sort((a, b) => a.at.localeCompare(b.at)).forEach((p) => p.run());

  // ------------------------------------------------------------ routes

  const entry = (id: string) => {
    const s = entries.get(id);
    if (!s) throw d.notFound('logbook entry');
    return s;
  };
  const byUsername = (id: string) => Object.entries(d.users).find(([, a]) => a.user.id === id);

  const api: R0Api = {
    async listUsers() {
      await d.delay();
      d.needAdmin();
      return Object.values(d.users)
        .map((a) => ({ ...a.user }))
        .sort((a, b) => a.displayName.localeCompare(b.displayName));
    },
    async createUser(input) {
      await d.delay();
      const me = d.needAdmin();
      const username = input.username?.trim().toLowerCase();
      if (!username || !/^[a-z0-9._-]{2,40}$/.test(username)) throw bad('username: 2-40 characters a-z 0-9 . _ -');
      if (d.users[username]) throw new ApiRequestError(409, 'conflict', 'Username already exists');
      if (!input.displayName?.trim()) throw bad('displayName is required');
      if (!input.password || input.password.length < 8) throw bad('password: at least 8 characters');
      const user: UserWithStatus = {
        id: `u${Object.keys(d.users).length + 1}`,
        username,
        displayName: input.displayName.trim(),
        role: input.role,
        locale: input.locale ?? 'sv',
        disabled: input.disabled ?? false,
        createdAt: new Date().toISOString(),
      };
      d.users[username] = { password: input.password, user };
      audit(me.displayName, 'user.create', 'user', user.id, `${username} (${user.role})`);
      return d.publicUser(user);
    },
    async updateUser(id, patch) {
      await d.delay();
      const me = d.needAdmin();
      const found = byUsername(id);
      if (!found) throw d.notFound('user');
      const [oldName, acc] = found;
      if (id === me.id && (patch.disabled || (patch.role && patch.role !== 'admin'))) throw bad('You cannot disable or demote yourself');
      if (patch.password !== undefined && patch.password.length < 8) throw bad('password: at least 8 characters');
      if (patch.displayName !== undefined && !patch.displayName.trim()) throw bad('displayName is required');
      const changes: string[] = [];
      if (patch.displayName !== undefined) (acc.user.displayName = patch.displayName.trim()), changes.push('name');
      if (patch.role) (acc.user.role = patch.role), changes.push(`role=${patch.role}`);
      if (patch.locale) (acc.user.locale = patch.locale), changes.push(`locale=${patch.locale}`);
      if (patch.disabled !== undefined) (acc.user.disabled = patch.disabled), changes.push(patch.disabled ? 'disabled' : 'enabled');
      if (patch.password) (acc.password = patch.password), changes.push('password reset');
      if (patch.username && patch.username !== oldName) {
        const nu = patch.username.trim().toLowerCase();
        if (d.users[nu]) throw new ApiRequestError(409, 'conflict', 'Username already exists');
        delete d.users[oldName];
        acc.user.username = nu;
        d.users[nu] = acc;
        changes.push(`username=${nu}`);
      }
      audit(me.displayName, 'user.update', 'user', id, `${acc.user.username}: ${changes.join(', ') || 'no change'}`);
      return d.publicUser(acc.user);
    },
    async updateMe(patch) {
      await d.delay();
      const me = d.needUser();
      const acc = Object.values(d.users).find((a) => a.user.id === me.id)!;
      if (patch.password !== undefined) {
        if (patch.currentPassword !== acc.password) throw new ApiRequestError(400, 'bad-request', 'Current password is wrong');
        if (patch.password.length < 8) throw bad('password: at least 8 characters');
        acc.password = patch.password;
        audit(me.displayName, 'user.password', 'user', me.id, `${me.username} changed own password`);
      }
      if (patch.locale) acc.user.locale = patch.locale;
      return d.publicUser(acc.user);
    },

    async listLogbook(machineId, q = {}) {
      await d.delay();
      d.needUser();
      const s = q.q?.trim().toLowerCase();
      return [...entries.values()]
        .filter((e) => e.machineId === machineId)
        .map(out)
        .filter(
          (e) =>
            (!q.type || e.type === q.type) &&
            (!q.status || e.status === q.status) &&
            (!q.before || e.occurredAt < q.before) &&
            (!q.linked || e.links.some((l) => l.ref === q.linked || l.ref.startsWith(`${q.linked}#`))) &&
            (!s || [e.title, e.body, e.authorName, ...e.links.map((l) => l.label)].some((x) => x.toLowerCase().includes(s))),
        )
        .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
        .slice(0, q.limit ?? 100);
    },
    async listOpenEntries() {
      await d.delay();
      d.needUser();
      return [...entries.values()]
        .map(out)
        .filter((e) => e.status === 'open')
        .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
    },
    async getEntry(id) {
      await d.delay(60);
      d.needUser();
      return out(entry(id));
    },
    async entryRevisions(id) {
      await d.delay(60);
      d.needUser();
      return structuredClone(entry(id).revisions);
    },
    async saveEntry(id, input) {
      await d.delay(200);
      const u = d.currentUser();
      if (!u) throw new ApiRequestError(401, 'unauthorized', 'Login required');
      if (!/^[0-9a-f-]{36}$/i.test(id)) throw bad('id must be a UUID');
      return save(id, input, u);
    },
    async uploadEntryPhoto(id, file, fileName, onProgress) {
      const u = d.currentUser();
      if (!u) throw new ApiRequestError(401, 'unauthorized', 'Login required');
      const s = entry(id);
      if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new ApiRequestError(415, 'bad-request', 'Only JPEG, PNG or WebP images');
      if (file.size > 15 * 1024 * 1024) throw new ApiRequestError(413, 'bad-request', 'Photo larger than 15 MB');
      for (let i = 1; i <= 4; i++) {
        await d.delay(60);
        onProgress?.(i / 4);
      }
      const p: EntryPhoto = { id: `p${photoBlobs.size + photoUrls.size + 1}-${Date.now().toString(36)}`, fileName, contentType: file.type, bytes: file.size, createdAt: new Date().toISOString() };
      photoBlobs.set(p.id, file);
      s.photos.push(p);
      audit(u.displayName, 'logbook.photo', 'logbook-entry', id, `photo ${fileName}`);
      return p;
    },
    logbookPhotoUrl(photoId) {
      let url = photoUrls.get(photoId);
      if (!url) {
        const blob = photoBlobs.get(photoId);
        if (!blob) return '';
        url = URL.createObjectURL(blob);
        photoUrls.set(photoId, url);
      }
      return url;
    },
    async acknowledgeEntry(id) {
      await d.delay();
      const u = d.needUser();
      const s = entry(id);
      if (latestRev(s).type !== 'handover') throw bad('Only handover entries can be acknowledged');
      if (!s.acknowledgements.some((a) => a.userName === u.displayName)) {
        s.acknowledgements.push({ userId: u.id, userName: u.displayName, at: new Date().toISOString() });
        audit(u.displayName, 'logbook.acknowledge', 'logbook-entry', id, `acknowledged "${latestRev(s).title}"`);
      }
      return out(s);
    },
    async logbookLinkCounts(versionId) {
      await d.delay(60);
      d.needUser();
      const mid = d.versionMachine(versionId);
      if (!mid) throw d.notFound('version');
      const counts: Record<string, number> = {};
      for (const s of entries.values()) {
        if (s.machineId !== mid) continue;
        const blocks = new Set(latestRev(s).links.map(blockOf).filter((b): b is string => !!b));
        for (const b of blocks) counts[b] = (counts[b] ?? 0) + 1;
      }
      return counts;
    },

    async listAudit(opts = {}) {
      await d.delay();
      d.needAdmin();
      const limit = opts.limit ?? 200;
      return events
        .filter((e) => opts.before === undefined || e.seq < opts.before)
        .slice()
        .reverse()
        .slice(0, limit);
    },
    async verifyAudit() {
      await d.delay(400);
      d.needAdmin();
      let prev = '0'.repeat(64);
      for (const e of events) {
        const { hash, prevHash, ...base } = e;
        if (prevHash !== prev || hash !== d.hashOf(prev + canonical(base))) return { ok: false, events: events.length, brokenAt: e.seq, lastHash: events[events.length - 1]?.hash ?? '' };
        prev = hash;
      }
      return { ok: true, events: events.length, lastHash: prev };
    },
    exportUrl() {
      // The mock cannot build a zip: a JSON file with the same parts stands in for it.
      const data = {
        manifest: { format: 'technician-export (demo, JSON instead of zip)', exportedAt: new Date().toISOString() },
        machines: d.machines,
        users: Object.values(d.users).map((a) => a.user),
        logbook: [...entries.values()],
        audit: events,
      };
      return URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    },
  };

  return { api, audit, saveEntryAs: save };
}
