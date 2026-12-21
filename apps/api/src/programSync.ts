import { randomUUID } from 'node:crypto';
import type { DriftStatus, EntryLink, GatewayStatus, LiveSample, NodeMapping, ProgramStatus } from '@tagzon/api-contract';
import { audit, type AuditActor } from './audit.js';
import type { Db } from './db.js';
import { badRequest, HttpError } from './errors.js';
import { saveEntry } from './logbook.js';
import { isUuid } from './repo.js';
import { CHANGES_FROM, CHANGES_WHERE, ORIGIN_DRIFT, stateOf } from './programState.js';
import type { VersionCache } from './versionCache.js';
import { getConfigRow, mappingFor, statusOf, type ConfigRow } from './online/service.js';

/**
 * Drift check (sync contract, part 3). A PLC block (tools/plc/Tagzon_Checksum.scl) writes the CPU's program
 * checksums (GetChecksum Scope 1 = standard, 2 = safety; ARRAY[0..7] OF BYTE) to "Tagzon_Checksum"; the R3
 * gateway reads them like any other value. The API compares them with the values an admin confirmed for a version.
 *
 * Readings: OPC UA subscriptions report changes only, so besides each delivered sample, every gateway sync in which
 * the gateway is connected and monitoring the node counts as one more reading of the last value.
 * Rule: a Good reading differing from the baseline (standard all-zero = partial download = always a difference)
 * for 2 consecutive readings opens a drift episode: one logbook entry + one audit event. When every checksum is
 * back at its baseline the episode ends (the entry stays). Nothing here can write to a PLC.
 */
export const CHECKSUM_DB = 'Tagzon_Checksum';
/** v0.21: PLCs set up before the rename to Tagzon carry the block as "Technician_Checksum"; it is read the same way. */
export const LEGACY_CHECKSUM_DB = 'Technician_Checksum';
const keysOf = (db: string) => ({ standard: `db:${db}.Standard`, safety: `db:${db}.Safety` }) as const;
export const CHECKSUM_KEYS = keysOf(CHECKSUM_DB);
const LEGACY_CHECKSUM_KEYS = keysOf(LEGACY_CHECKSUM_DB);
export const DRIFT_ACTOR = 'Tagzon (kontrollsumma)';
export const DRIFT_TITLE = 'Programmet i CPU:n har ändrats';
const DRIFT_READINGS = 2;
const ZERO = '0'.repeat(16);

type Kind = keyof typeof CHECKSUM_KEYS;
const KINDS: Kind[] = ['standard', 'safety'];

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : new Date(String(d)).toISOString());

/**
 * Hex of an 8-byte checksum as the gateway delivers it: the OPC UA client gives a Byte[] as Uint8Array, which the gateway
 * sends JSON-encoded ('{"0":63,"1":161,...}'); also accepted: a JSON array, a serialised Buffer, a number array and
 * 16 hex digits (optionally "16#"-prefixed or separated). Anything else: undefined.
 */
export function checksumHex(v: unknown): string | undefined {
  let x: unknown = v;
  if (typeof x === 'string') {
    const t = x.trim();
    const compact = t.replace(/^16#/i, '').replace(/[\s:,-]/g, '');
    if (/^[0-9a-f]{16}$/i.test(compact)) return compact.toLowerCase();
    try {
      x = JSON.parse(t);
    } catch {
      return undefined;
    }
  }
  let bytes: unknown[] | undefined;
  if (Array.isArray(x)) bytes = x;
  else if (x && ArrayBuffer.isView(x)) bytes = [...new Uint8Array((x as Uint8Array).buffer, (x as Uint8Array).byteOffset, (x as Uint8Array).byteLength)];
  else if (x && typeof x === 'object') {
    const o = x as Record<string, unknown>;
    if (o.type === 'Buffer' && Array.isArray(o.data)) bytes = o.data;
    else {
      const keys = Object.keys(o);
      if (keys.length && keys.every((k, i) => k === String(i))) bytes = keys.map((k) => o[k]);
    }
  }
  if (!bytes || bytes.length !== 8 || !bytes.every((b) => typeof b === 'number' && Number.isInteger(b) && b >= 0 && b <= 255)) return undefined;
  return (bytes as number[]).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The checksum DB a program uses: "Tagzon_Checksum" when it has it, else the older "Technician_Checksum". */
export function checksumDbIn(map: Map<string, NodeMapping>): string {
  if (KINDS.some((k) => map.has(CHECKSUM_KEYS[k]))) return CHECKSUM_DB;
  return KINDS.some((k) => map.has(LEGACY_CHECKSUM_KEYS[k])) ? LEGACY_CHECKSUM_DB : CHECKSUM_DB;
}
const keysIn = (map: Map<string, NodeMapping>) => (checksumDbIn(map) === CHECKSUM_DB ? CHECKSUM_KEYS : LEGACY_CHECKSUM_KEYS);

/** The checksum nodes of a program model's node map (only when the program contains the DB). */
export function checksumNodes(map: Map<string, NodeMapping>): Partial<Record<Kind, NodeMapping>> {
  const out: Partial<Record<Kind, NodeMapping>> = {};
  const keys = keysIn(map);
  for (const k of KINDS) {
    const m = map.get(keys[k]);
    if (m) out[k] = m;
  }
  return out;
}

/** Keys the gateway must always monitor (top priority) when the connection is enabled. */
export const checksumKeysIn = (map: Map<string, NodeMapping>) => {
  const keys = keysIn(map);
  return KINDS.map((k) => keys[k]).filter((k) => map.has(k));
};

// ---------------------------------------------------------------- state rows

interface StateRow {
  machine_id: string;
  standard: string | null;
  standard_quality: string | null;
  standard_at: unknown;
  safety: string | null;
  safety_quality: string | null;
  safety_at: unknown;
  standard_diffs: number;
  safety_diffs: number;
  first_diff_at: unknown;
  drift_since: unknown;
  drift_safety: boolean;
  logbook_entry_id: string | null;
}

interface BaselineRow {
  machine_id: string;
  version_id: string;
  standard: string | null;
  safety: string | null;
  confirmed_at: unknown;
  confirmed_by_name: string;
}

const getState = async (db: Db, machineId: string, lock = false) =>
  (await db.query<StateRow>(`SELECT * FROM program_checksum_state WHERE machine_id = $1${lock ? ' FOR UPDATE' : ''}`, [machineId])).rows[0];
const getBaseline = async (db: Db, machineId: string) =>
  (await db.query<BaselineRow>('SELECT * FROM program_baselines WHERE machine_id = $1', [machineId])).rows[0];

// ---------------------------------------------------------------- tracker (called from the gateway sync)

interface Reading {
  kind: Kind;
  hex: string | null;
  quality: string;
  at: string;
}

const queues = new Map<string, Promise<unknown>>();
/** One tracker run at a time per machine (in addition to the row lock). */
function serial<T>(machineId: string, fn: () => Promise<T>): Promise<T> {
  const prev = queues.get(machineId) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  queues.set(machineId, next);
  void next.finally(() => queues.get(machineId) === next && queues.delete(machineId)).catch(() => undefined);
  return next;
}

export interface TrackDeps {
  db: Db;
  versions: VersionCache;
}

/**
 * Feed one gateway sync into the drift tracker.
 * @param sentBefore node ids the gateway was told to monitor before this sync (it monitors them now)
 */
export async function trackChecksums(deps: TrackDeps, row: ConfigRow, samples: LiveSample[], status: GatewayStatus, sentBefore: Set<string>): Promise<void> {
  if (!row.enabled) return;
  const ctx = await mappingFor(deps.db, deps.versions, row);
  const nodes = checksumNodes(ctx.map);
  if (!nodes.standard && !nodes.safety) return;
  await serial(row.machine_id, () =>
    deps.db.transaction(async (tx) => {
      await tx.query('INSERT INTO program_checksum_state (machine_id) VALUES ($1) ON CONFLICT (machine_id) DO NOTHING', [row.machine_id]);
      const st = (await getState(tx, row.machine_id, true))!;
      const readings: Reading[] = [];
      const missing = new Set(status.missingNodes);
      const now = new Date().toISOString();
      for (const kind of KINDS) {
        const m = nodes[kind];
        if (!m) continue;
        const own = samples.filter((s) => s.key === m.key).sort((a, b) => a.seq - b.seq);
        for (const s of own) readings.push({ kind, hex: checksumHex(s.value) ?? null, quality: s.quality, at: s.sourceTime ?? s.serverTime });
        // No new sample: the value is unchanged, which is one more reading while the gateway monitors the node.
        if (!own.length && status.state === 'connected' && sentBefore.has(m.nodeId) && !missing.has(m.nodeId) && st[`${kind}_quality`] === 'Good') {
          readings.push({ kind, hex: st[kind], quality: 'Good', at: now });
        }
      }
      if (!readings.length) return;
      readings.sort((a, b) => a.at.localeCompare(b.at));

      const base = await getBaseline(tx, row.machine_id);
      const cur = { ...st, standard_diffs: Number(st.standard_diffs), safety_diffs: Number(st.safety_diffs) };
      let firstDiff: string | null = cur.first_diff_at ? iso(cur.first_diff_at) : null;
      for (const r of readings) {
        cur[r.kind] = r.hex;
        cur[`${r.kind}_quality`] = r.quality;
        cur[`${r.kind}_at`] = r.at;
        if (r.quality !== 'Good' || !base) continue;
        const b = base[r.kind];
        if (b === null || b === undefined) continue; // this checksum was not part of the confirmation
        const differs = r.hex !== b || (r.kind === 'standard' && r.hex === ZERO);
        if (differs) {
          cur[`${r.kind}_diffs`] += 1;
          firstDiff ??= r.at;
        } else cur[`${r.kind}_diffs`] = 0;
      }
      if (cur.standard_diffs === 0 && cur.safety_diffs === 0) firstDiff = null;

      let driftSince: string | null = cur.drift_since ? iso(cur.drift_since) : null;
      let driftSafety = !!cur.drift_safety;
      let entryId = cur.logbook_entry_id;
      const drifting = cur.standard_diffs >= DRIFT_READINGS || cur.safety_diffs >= DRIFT_READINGS;
      const actor: AuditActor = { id: null, displayName: DRIFT_ACTOR };
      if (!driftSince && drifting) {
        driftSince = firstDiff ?? now;
        driftSafety = cur.safety_diffs >= DRIFT_READINGS;
        entryId = await writeDriftEntry(tx, row.machine_id, base!, cur, driftSince, driftSafety, ctx.version?.model.blocks.find((b) => b.name === CHECKSUM_DB || b.name === LEGACY_CHECKSUM_DB)?.id);
      } else if (driftSince && cur.standard_diffs === 0 && cur.safety_diffs === 0) {
        await audit(tx, actor, 'program.drift-end', 'machine', row.machine_id, `The CPU's program checksum is back at the value confirmed for the baseline version (drift since ${driftSince})`, {
          versionId: base?.version_id,
          standard: cur.standard,
          safety: cur.safety,
          logbookEntryId: entryId,
        });
        driftSince = null;
        driftSafety = false;
        entryId = null;
      } else if (driftSince && cur.safety_diffs >= DRIFT_READINGS) driftSafety = true;

      await tx.query(
        `UPDATE program_checksum_state SET standard = $2, standard_quality = $3, standard_at = $4, safety = $5, safety_quality = $6, safety_at = $7,
           standard_diffs = $8, safety_diffs = $9, first_diff_at = $10, drift_since = $11, drift_safety = $12, logbook_entry_id = $13, updated_at = now()
         WHERE machine_id = $1`,
        [
          row.machine_id,
          cur.standard,
          cur.standard_quality,
          cur.standard_at ? iso(cur.standard_at) : null,
          cur.safety,
          cur.safety_quality,
          cur.safety_at ? iso(cur.safety_at) : null,
          cur.standard_diffs,
          cur.safety_diffs,
          firstDiff,
          driftSince,
          driftSafety,
          entryId,
        ],
      );
    }),
  );
}

async function writeDriftEntry(
  tx: Db,
  machineId: string,
  base: BaselineRow,
  cur: Pick<StateRow, 'standard' | 'safety' | 'standard_diffs' | 'safety_diffs'>,
  since: string,
  safety: boolean,
  checksumBlockId: string | undefined,
): Promise<string> {
  const latest = (await tx.query<{ id: string; seq: number }>('SELECT id, seq FROM program_versions WHERE machine_id = $1 ORDER BY seq DESC LIMIT 1', [machineId])).rows[0];
  const baseSeq = (await tx.query<{ seq: number }>('SELECT seq FROM program_versions WHERE id = $1', [base.version_id])).rows[0]?.seq;
  const show = (h: string | null) => (h === null ? '-' : h === ZERO ? `${h} (ogiltig: delvis nedladdning)` : h);
  const lines = [
    `Programmets kontrollsumma i CPU:n skiljer sig från värdet som bekräftades för version ${baseSeq ?? '?'} (${iso(base.confirmed_at).slice(0, 10)}, ${base.confirmed_by_name}).`,
    '',
    `Standardprogram: bekräftad ${show(base.standard)}, nu ${show(cur.standard)}${Number(cur.standard_diffs) >= DRIFT_READINGS ? ' (ändrad)' : ''}`,
    `Säkerhetsprogram: bekräftad ${show(base.safety)}, nu ${show(cur.safety)}${Number(cur.safety_diffs) >= DRIFT_READINGS ? ' (ändrad)' : ''}`,
    '',
    'Ett ändrat program har laddats ned till CPU:n. Jämför projekt och CPU i TIA Portal (offline/online), exportera projektet och ladda upp det som en ny version, och bekräfta sedan att CPU:n kör den versionen.',
  ];
  const links: EntryLink[] = [];
  if (checksumBlockId && latest) links.push({ kind: 'block', ref: checksumBlockId, label: `${checksumBlockId} ${CHECKSUM_DB}`, versionId: latest.id });
  const id = randomUUID();
  const actor: AuditActor = { id: null, displayName: DRIFT_ACTOR };
  const r = await saveEntry(
    tx,
    actor,
    id,
    { machineId, type: 'change', status: 'open', title: DRIFT_TITLE, body: lines.join('\n'), occurredAt: since, safety, programChanged: true, versionId: latest?.id, links },
    { authorLabel: DRIFT_ACTOR, origin: ORIGIN_DRIFT },
  );
  await audit(tx, actor, 'program.drift', 'machine', machineId, `The CPU's program checksum changed since version ${baseSeq ?? '?'} was confirmed${safety ? ' (safety program)' : ''}: logbook entry written`, {
    versionId: base.version_id,
    baseline: { standard: base.standard, safety: base.safety },
    current: { standard: cur.standard, safety: cur.safety },
    driftSince: since,
    safety,
    logbookEntryId: id,
    revision: r.revision,
  });
  return id;
}

// ---------------------------------------------------------------- confirm

/**
 * Take the current Good checksums as the baseline of `versionId`. Throws 409 when there is no current Good value
 * (no online connection, gateway not connected, checksum DB not in the program, not read yet, or the standard
 * checksum is all zeros = partial download).
 */
export async function confirmBaseline(deps: TrackDeps, machineId: string, versionId: unknown, actor: { id?: string | null; displayName: string }, via: string): Promise<void> {
  if (typeof versionId !== 'string' || !isUuid(versionId)) throw badRequest('versionId is required');
  const v = await deps.db.query<{ seq: number }>('SELECT seq FROM program_versions WHERE id = $1 AND machine_id = $2', [versionId, machineId]);
  if (!v.rows[0]) throw badRequest('versionId is not a program version of this machine');
  const conflict = (msg: string) => new HttpError(409, 'conflict', msg);
  const row = await getConfigRow(deps.db, machineId);
  if (!row) throw conflict('No online connection: there is no checksum read from the CPU to confirm');
  if (statusOf(row).state !== 'connected') throw conflict('The gateway is not connected: no current checksum value');
  const nodes = checksumNodes((await mappingFor(deps.db, deps.versions, row)).map);
  if (!nodes.standard && !nodes.safety) throw conflict(`The program has no "${CHECKSUM_DB}" DB: no checksum to confirm`);
  await deps.db.transaction(async (tx) => {
    const st = await getState(tx, machineId, true);
    const good = (k: Kind) => (nodes[k] && st && st[`${k}_quality`] === 'Good' && st[k] ? st[k] : null);
    const standard = good('standard');
    const safety = good('safety');
    if (nodes.standard && !standard) throw conflict('No current Good value of the standard checksum');
    if (!standard && !safety) throw conflict('No current Good checksum value');
    if (standard === ZERO) throw conflict('The standard checksum is all zeros (partial download): do a full download first');
    await tx.query(
      `INSERT INTO program_baselines (machine_id, version_id, standard, safety, confirmed_at, confirmed_by, confirmed_by_name) VALUES ($1,$2,$3,$4,now(),$5,$6)
       ON CONFLICT (machine_id) DO UPDATE SET version_id = $2, standard = $3, safety = $4, confirmed_at = now(), confirmed_by = $5, confirmed_by_name = $6`,
      [machineId, versionId, standard, safety, actor.id ?? null, actor.displayName],
    );
    await tx.query(
      `UPDATE program_checksum_state SET standard_diffs = 0, safety_diffs = 0, first_diff_at = NULL, drift_since = NULL, drift_safety = false, logbook_entry_id = NULL, updated_at = now()
       WHERE machine_id = $1`,
      [machineId],
    );
    await audit(tx, actor, 'program.confirm', 'machine', machineId, `Confirmed that the CPU runs program version ${v.rows[0]!.seq} (${via})`, {
      versionId,
      standard,
      safety,
      via,
      endedDrift: st?.drift_since ? iso(st.drift_since) : undefined,
    });
  });
}

// ---------------------------------------------------------------- status

export async function programStatus(deps: TrackDeps, machineId: string): Promise<ProgramStatus> {
  const { db } = deps;
  const latest = (await db.query<{ id: string; created_at: unknown }>('SELECT id, created_at FROM program_versions WHERE machine_id = $1 ORDER BY seq DESC LIMIT 1', [machineId])).rows[0];
  const changes = (
    await db.query<{ id: string; title: string; occurred_at: unknown; author_name: string }>(
      `SELECT e.id, r.title, e.occurred_at, coalesce(u.display_name, e.created_by_label, '-') AS author_name
       FROM ${CHANGES_FROM} LEFT JOIN users u ON u.id = e.created_by
       WHERE ${CHANGES_WHERE} AND e.machine_id = $1
       ORDER BY e.occurred_at DESC, e.created_at DESC`,
      [machineId],
    )
  ).rows.map((r) => ({ entryId: r.id, title: r.title, occurredAt: iso(r.occurred_at), authorName: r.author_name }));

  const out: ProgramStatus = { state: 'no-version', changesAfterUpload: latest ? changes : [] };
  if (latest) {
    out.latestVersionId = latest.id;
    out.latestVersionAt = iso(latest.created_at);
  }
  let drift: DriftStatus | undefined;
  let goodRead = false;
  const row = await getConfigRow(db, machineId);
  if (row) {
    const nodes = checksumNodes((await mappingFor(db, deps.versions, row)).map);
    if (nodes.standard || nodes.safety) {
      drift = { nodes: {} };
      if (nodes.standard) drift.nodes.standard = nodes.standard.nodeId;
      if (nodes.safety) drift.nodes.safety = nodes.safety.nodeId;
      const [st, base] = await Promise.all([getState(db, machineId), getBaseline(db, machineId)]);
      goodRead = !!st && KINDS.some((k) => nodes[k] && st[`${k}_quality`] === 'Good');
      if (st && (st.standard_quality || st.safety_quality)) {
        const parts = KINDS.filter((k) => nodes[k] && st[`${k}_quality`]);
        const bad = parts.map((k) => st[`${k}_quality`]!).find((q) => q !== 'Good');
        const times = parts.map((k) => st[`${k}_at`]).filter(Boolean).map(iso).sort();
        drift.current = { at: times[times.length - 1] ?? iso(new Date()), quality: bad ?? 'Good' };
        if (nodes.standard && st.standard) drift.current.standard = st.standard;
        if (nodes.safety && st.safety) drift.current.safety = st.safety;
      }
      if (base) {
        drift.baseline = { versionId: base.version_id, confirmedAt: iso(base.confirmed_at), confirmedByName: base.confirmed_by_name };
        if (base.standard) drift.baseline.standard = base.standard;
        if (base.safety) drift.baseline.safety = base.safety;
      }
      if (st?.drift_since) drift.driftSince = iso(st.drift_since);
      if (st?.drift_since && st.logbook_entry_id) drift.logbookEntryId = st.logbook_entry_id;
      out.drift = drift;
    }
  }
  out.state = stateOf({
    hasVersion: !!latest,
    drifting: !!drift?.driftSince,
    changesAfterUpload: out.changesAfterUpload.length,
    checksumRead: goodRead,
    latestConfirmed: !!drift?.baseline && drift.baseline.versionId === latest?.id,
  });
  return out;
}
