/**
 * Writing values (v0.12): the fixed rules of the API side. The checks here run when a write is requested, again when
 * it is approved, and the gateway's writer runs its own again before it writes (see apps/gateway/src/opcua/writer.ts).
 * Nothing in this module talks to a PLC: approved writes travel to the gateway with its sync instructions.
 */
import { randomUUID } from 'node:crypto';
import type { GatewayWrite, User, WriteAllowEntry, WriteLevel, WriteOrigin, WriteRequest, WriteResult, WriteStatus, WriteValue } from '@tagzon/api-contract';
import type { Db } from '../db.js';
import type { VersionCache, LoadedVersion } from '../versionCache.js';
import type { OnlineHub } from '../online/hub.js';
import { getConfigRow, mappingFor, protocolOf, type ConfigRow } from '../online/service.js';
import { ioListFor } from '../io.js';
import { audit } from '../audit.js';
import { badRequest, HttpError } from '../errors.js';
import { levelAllows } from './identity.js';

/** A pending request waits this long for the second person; an approved one this long for the gateway. */
export const PENDING_TTL_MS = 15 * 60_000;
export const APPROVED_TTL_MS = 90_000;
/** The gateway's last sync must be this recent for the machine to count as reachable. */
const GATEWAY_FRESH_MS = 30_000;
/** Protocols the gateway can write over (v0.17: the Web API too; S7comm stays read-only). */
const WRITE_PROTOCOLS = new Set(['opcua', 'webapi']);

export interface WriteDeps {
  db: Db;
  versions: VersionCache;
  hub: OnlineHub;
}

// ---------------------------------------------------------------- rows

interface AllowRow {
  id: string;
  machine_id: string;
  key: string;
  label: string;
  datatype: string;
  min_value: number | null;
  max_value: number | null;
  max_step: number | null;
  remote_allowed: boolean;
  readback_key: string | null;
}

export const toAllow = (r: AllowRow): WriteAllowEntry => ({
  id: r.id,
  key: r.key,
  label: r.label,
  datatype: r.datatype,
  ...(r.min_value != null ? { min: r.min_value } : {}),
  ...(r.max_value != null ? { max: r.max_value } : {}),
  ...(r.max_step != null ? { maxStep: r.max_step } : {}),
  remoteAllowed: r.remote_allowed,
  ...(r.readback_key ? { readbackKey: r.readback_key } : {}),
});

export async function allowList(db: Db, machineId: string): Promise<AllowRow[]> {
  return (await db.query<AllowRow>('SELECT * FROM write_allowlist WHERE machine_id = $1 ORDER BY lower(label)', [machineId])).rows;
}

export async function writeSettings(db: Db, machineId: string) {
  const { rows } = await db.query<{ enabled: boolean; enable_key: string | null; changed_at: string | Date; display_name: string | null }>(
    'SELECT s.enabled, s.enable_key, s.changed_at, u.display_name FROM write_settings s LEFT JOIN users u ON u.id = s.changed_by WHERE s.machine_id = $1',
    [machineId],
  );
  return rows[0];
}

interface RequestRow {
  id: string;
  machine_id: string;
  key: string;
  label: string;
  datatype: string;
  node_id: string;
  old_value: unknown;
  new_value: unknown;
  reason: string;
  status: WriteStatus;
  requested_by: string | null;
  requester: string | null;
  requested_from: WriteOrigin;
  requested_at: string | Date;
  decider: string | null;
  decided_from: WriteOrigin | null;
  decided_at: string | Date | null;
  decision_note: string | null;
  expires_at: string | Date;
  result: unknown;
  done_at: string | Date | null;
}

const iso = (d: string | Date) => new Date(d).toISOString();
const parse = <T>(v: unknown): T => (typeof v === 'string' ? (JSON.parse(v) as T) : (v as T));

export function toRequest(r: RequestRow): WriteRequest {
  return {
    id: r.id,
    machineId: r.machine_id,
    key: r.key,
    label: r.label,
    datatype: r.datatype,
    oldValue: r.old_value == null ? null : parse<WriteValue>(r.old_value),
    newValue: parse<WriteValue>(r.new_value),
    reason: r.reason,
    status: r.status,
    requestedBy: r.requester ?? '?',
    ...(r.requested_by ? { requestedById: r.requested_by } : {}),
    requestedFrom: r.requested_from,
    requestedAt: iso(r.requested_at),
    ...(r.decider ? { decidedBy: r.decider } : {}),
    ...(r.decided_from ? { decidedFrom: r.decided_from } : {}),
    ...(r.decided_at ? { decidedAt: iso(r.decided_at) } : {}),
    ...(r.decision_note ? { decisionNote: r.decision_note } : {}),
    expiresAt: iso(r.expires_at),
    ...(r.result ? { result: parse<WriteResult>(r.result) } : {}),
    ...(r.done_at ? { doneAt: iso(r.done_at) } : {}),
  };
}

const REQUEST_SELECT = `SELECT r.*, ru.display_name AS requester, du.display_name AS decider
  FROM write_requests r LEFT JOIN users ru ON ru.id = r.requested_by LEFT JOIN users du ON du.id = r.decided_by`;

export async function getRequestRow(db: Db, id: string): Promise<RequestRow | undefined> {
  return (await db.query<RequestRow>(`${REQUEST_SELECT} WHERE r.id = $1`, [id])).rows[0];
}

export async function listRequests(db: Db, machineId: string, limit = 50): Promise<WriteRequest[]> {
  await expireOld(db);
  const { rows } = await db.query<RequestRow>(`${REQUEST_SELECT} WHERE r.machine_id = $1 ORDER BY r.requested_at DESC LIMIT $2`, [machineId, limit]);
  return rows.map(toRequest);
}

/** Pending past their time expire; approved / sent ones the gateway never answered fail. */
export async function expireOld(db: Db): Promise<void> {
  await db.query(`UPDATE write_requests SET status = 'expired', done_at = now() WHERE status = 'pending' AND expires_at < now()`);
  await db.query(
    `UPDATE write_requests SET status = 'failed', done_at = now(),
       result = jsonb_build_object('id', id::text, 'ok', false, 'error', 'No result from the gateway in time; nothing is known to be written', 'at', now())
     WHERE status IN ('approved', 'sent') AND expires_at < now() - interval '30 seconds'`,
  );
}

// ---------------------------------------------------------------- values

const INT_RANGES: Record<string, [number, number]> = {
  sint: [-128, 127],
  usint: [0, 255],
  byte: [0, 255],
  int: [-32768, 32767],
  uint: [0, 65535],
  word: [0, 65535],
  dint: [-2147483648, 2147483647],
  udint: [0, 4294967295],
  dword: [0, 4294967295],
};
const REAL = new Set(['real', 'lreal']);

/** Only elementary types that are safe to write as one value: Bool, the integers above, Real and LReal. */
export function writableType(datatype: string): 'bool' | 'int' | 'real' | undefined {
  const t = datatype.trim().toLowerCase();
  if (t === 'bool') return 'bool';
  if (t in INT_RANGES) return 'int';
  if (REAL.has(t)) return 'real';
  return undefined;
}

/** Why a value may not be written for this entry (empty: fine). `current` is the live value, for the step limit. */
export function valueProblems(entry: WriteAllowEntry, value: unknown, current: unknown): string[] {
  const kind = writableType(entry.datatype);
  if (!kind) return [`${entry.datatype} values cannot be written`];
  if (kind === 'bool') return typeof value === 'boolean' ? [] : ['A Bool takes true or false'];
  if (typeof value !== 'number' || !Number.isFinite(value)) return ['Not a number'];
  const out: string[] = [];
  if (kind === 'int') {
    const [lo, hi] = INT_RANGES[entry.datatype.trim().toLowerCase()]!;
    if (!Number.isInteger(value)) out.push(`${entry.datatype} takes whole numbers`);
    if (value < lo || value > hi) out.push(`Outside the ${entry.datatype} range ${lo}..${hi}`);
  }
  if (entry.min !== undefined && value < entry.min) out.push(`Below the minimum ${entry.min}`);
  if (entry.max !== undefined && value > entry.max) out.push(`Above the maximum ${entry.max}`);
  if (entry.maxStep !== undefined) {
    if (typeof current !== 'number') out.push('The current value is unknown, so the largest single change cannot be checked');
    else if (Math.abs(value - current) > entry.maxStep) out.push(`Changes the value by more than ${entry.maxStep} at once (now ${current})`);
  }
  return out;
}

// ---------------------------------------------------------------- the machine's state

export interface MachineWriteState {
  row?: ConfigRow;
  version?: LoadedVersion;
  enabled: boolean;
  enableKey?: string;
  enableValue?: boolean;
  gatewayReady: boolean;
  allow: AllowRow[];
  nodeOf: (key: string) => { nodeId: string; datatype?: string } | undefined;
}

export async function machineState(deps: WriteDeps, machineId: string): Promise<MachineWriteState> {
  const [settings, allow, row] = await Promise.all([writeSettings(deps.db, machineId), allowList(deps.db, machineId), getConfigRow(deps.db, machineId)]);
  const ctx = row ? await mappingFor(deps.db, deps.versions, row) : undefined;
  const sync = deps.hub.syncState(machineId);
  const enableKey = settings?.enable_key ?? undefined;
  const enableCell = enableKey ? deps.hub.get(machineId, enableKey) : undefined;
  return {
    row,
    version: ctx?.version,
    enabled: !!settings?.enabled,
    enableKey,
    enableValue: enableCell && enableCell.quality.startsWith('Good') && typeof enableCell.value === 'boolean' ? enableCell.value : undefined,
    // writing is built for OPC UA and (v0.17) the Web API; S7comm stays read-only
    gatewayReady: !!row?.enabled && WRITE_PROTOCOLS.has(protocolOf(row)) && !!sync?.connected && Date.now() - sync.lastSyncAt < GATEWAY_FRESH_MS,
    allow,
    nodeOf: (key) => {
      const m = ctx?.map.get(key);
      return m ? { nodeId: m.nodeId, datatype: m.datatype } : undefined;
    },
  };
}

/** Why this user may not act on this machine now (request or approve). Empty: allowed. */
export function userBlockers(level: WriteLevel, origin: WriteOrigin, passkeys: number, st: MachineWriteState): string[] {
  const out: string[] = [];
  if (level === 'none') out.push('You have no write right');
  else if (!levelAllows(level, origin)) out.push('Your write right is for the plant network only');
  if (!passkeys) out.push('Register a passkey or security key first');
  if (!st.enabled) out.push('Writing is switched off for this machine');
  if (!st.enableKey) out.push('No PLC enable bit is set up');
  else if (st.enableValue !== true) out.push('The PLC enable bit is not on (the PLC does not allow writes now)');
  if (!st.gatewayReady) out.push('The gateway is not connected over OPC UA or the Web API');
  return out;
}

/** Every check for one value at this moment: entry, origin, limits. Returns the entry. */
export function checkValue(deps: WriteDeps, machineId: string, st: MachineWriteState, origin: WriteOrigin, key: string, value: unknown): WriteAllowEntry {
  const row = st.allow.find((a) => a.key === key);
  if (!row) throw new HttpError(403, 'forbidden', 'This value is not on the machine’s write allow-list');
  const entry = toAllow(row);
  if (origin === 'remote' && !entry.remoteAllowed) throw new HttpError(403, 'forbidden', 'This value may only be written from the plant network');
  if (!st.nodeOf(key)) throw new HttpError(409, 'conflict', 'The value has no PLC address in the current program version');
  const cur = deps.hub.get(machineId, key);
  const problems = valueProblems(entry, value, cur && cur.quality.startsWith('Good') ? cur.value : undefined);
  if (problems.length) throw new HttpError(422, 'out-of-limits', problems.join('; '));
  return entry;
}

// ---------------------------------------------------------------- allow-list rules

/** Fail-safe data and anything that is not a single elementary value can never be put on the allow-list. */
export function allowProblems(version: LoadedVersion | undefined, key: string, datatype: string | undefined): string[] {
  const out: string[] = [];
  if (!/^(tag|db):/.test(key)) out.push('Only PLC tags and DB members can be written');
  if (!datatype || !writableType(datatype)) out.push(`${datatype ?? 'This'} values cannot be written (Bool, integers and Real only)`);
  if (version) {
    const model = version.model;
    if (key.startsWith('db:')) {
      const dbName = key.slice(3).split('.')[0]!;
      const b = model.blocks.find((x) => x.kind === 'DB' && x.name === dbName);
      if (b?.safety) out.push('Fail-safe (F) data can never be written');
    }
    if (key.startsWith('tag:')) {
      const name = key.slice(4);
      const tag = model.tags.find((t) => t.name === name);
      if (tag?.address && /^%?[IE]/i.test(tag.address)) out.push('Inputs come from the field and cannot be written');
      if (ioListFor(version).some((p) => p.safety && p.symbol === name)) out.push('Fail-safe (F) I/O can never be written');
    }
  }
  return out;
}

// ---------------------------------------------------------------- requests and decisions

export async function createRequest(
  deps: WriteDeps,
  user: User,
  machineId: string,
  origin: WriteOrigin,
  st: MachineWriteState,
  entry: WriteAllowEntry,
  value: WriteValue,
  reason: string,
): Promise<WriteRequest> {
  const id = randomUUID();
  const cur = deps.hub.get(machineId, entry.key);
  await deps.db.transaction(async (tx) => {
    await tx.query(
      `INSERT INTO write_requests (id, machine_id, key, label, datatype, node_id, old_value, new_value, reason, status, requested_by, requested_from, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending',$10,$11, now() + make_interval(secs => $12))`,
      [
        id,
        machineId,
        entry.key,
        entry.label,
        entry.datatype,
        st.nodeOf(entry.key)!.nodeId,
        cur && cur.quality.startsWith('Good') ? JSON.stringify(cur.value) : null,
        JSON.stringify(value),
        reason,
        user.id,
        origin,
        PENDING_TTL_MS / 1000,
      ],
    );
    await audit(tx, user, 'write.request', 'machine', machineId, `Requested to write ${entry.label} = ${String(value)} (${origin})`, {
      requestId: id,
      key: entry.key,
      value,
      old: cur?.value ?? null,
      reason,
      origin,
    });
  });
  return toRequest((await getRequestRow(deps.db, id))!);
}

export async function decide(deps: WriteDeps, user: User, req: RequestRow, origin: WriteOrigin, approve: boolean, note: string | undefined): Promise<WriteRequest> {
  const status: WriteStatus = approve ? 'approved' : 'rejected';
  await deps.db.transaction(async (tx) => {
    const { rows: changed } = await tx.query(
      `UPDATE write_requests SET status = $2, decided_by = $3, decided_from = $4, decided_at = now(), decision_note = $5,
         expires_at = CASE WHEN $2 = 'approved' THEN now() + make_interval(secs => $6) ELSE expires_at END,
         done_at = CASE WHEN $2 = 'rejected' THEN now() ELSE NULL END
       WHERE id = $1 AND status = 'pending' AND expires_at > now() RETURNING id`,
      [req.id, status, user.id, origin, note ?? null, APPROVED_TTL_MS / 1000],
    );
    if (!changed.length) throw new HttpError(409, 'conflict', 'The request is no longer pending');
    await audit(tx, user, approve ? 'write.approve' : 'write.reject', 'machine', req.machine_id, `${approve ? 'Approved' : 'Rejected'} writing ${req.label} = ${String(parse(req.new_value))}`, {
      requestId: req.id,
      origin,
      note: note ?? null,
    });
  });
  return toRequest((await getRequestRow(deps.db, req.id))!);
}

// ---------------------------------------------------------------- gateway hand-off

/** Keys the gateway should monitor for writing: the enable bit and the allow-listed values (their current value). */
export async function writeInterestKeys(db: Db, machineId: string): Promise<string[]> {
  const s = await writeSettings(db, machineId);
  if (!s?.enabled) return [];
  return [...(s.enable_key ? [s.enable_key] : []), ...(await allowList(db, machineId)).flatMap((a) => [a.key, ...(a.readback_key ? [a.readback_key] : [])])];
}

/** Approved writes for this gateway (marked sent). Writing must still be on and the entry still on the allow-list. */
export async function gatewayWrites(deps: WriteDeps, row: ConfigRow): Promise<GatewayWrite[]> {
  await expireOld(deps.db);
  const { rows } = await deps.db.query<RequestRow>(`${REQUEST_SELECT} WHERE r.machine_id = $1 AND r.status IN ('approved', 'sent') AND r.expires_at > now()`, [row.machine_id]);
  if (!rows.length) return [];
  const st = await machineState(deps, row.machine_id);
  const enable = st.enableKey ? st.nodeOf(st.enableKey) : undefined;
  const out: GatewayWrite[] = [];
  for (const r of rows) {
    const a = st.allow.find((x) => x.key === r.key);
    if (!st.enabled || !a || !enable || !WRITE_PROTOCOLS.has(protocolOf(row))) {
      await finish(deps.db, r.machine_id, { id: r.id, ok: false, error: 'Writing was switched off or the value left the allow-list before it was sent', at: new Date().toISOString() });
      continue;
    }
    // v0.17 the address approved must still be the value's address now (a protocol or program change in between
    // would otherwise send a stale address, e.g. an OPC UA node id to the Web API writer)
    if (st.nodeOf(r.key)?.nodeId !== r.node_id) {
      await finish(deps.db, r.machine_id, { id: r.id, ok: false, error: 'The PLC address of the value changed after approval (protocol or program changed); ask again', at: new Date().toISOString() });
      continue;
    }
    const e = toAllow(a);
    out.push({
      id: r.id,
      key: r.key,
      nodeId: r.node_id,
      datatype: r.datatype,
      value: parse<WriteValue>(r.new_value),
      ...(e.min !== undefined ? { min: e.min } : {}),
      ...(e.max !== undefined ? { max: e.max } : {}),
      ...(e.maxStep !== undefined ? { maxStep: e.maxStep } : {}),
      enableNodeId: enable.nodeId,
      expiresAt: iso(r.expires_at),
    });
  }
  if (out.length) await deps.db.query(`UPDATE write_requests SET status = 'sent' WHERE id = ANY($1::uuid[]) AND status = 'approved'`, [out.map((w) => w.id)]);
  return out;
}

async function finish(db: Db, machineId: string, r: WriteResult) {
  const { rows } = await db.query<{ label: string }>(
    `UPDATE write_requests SET status = $2, result = $3::jsonb, done_at = now() WHERE id = $1 AND machine_id = $4 AND status IN ('approved', 'sent') RETURNING label`,
    [r.id, r.ok ? 'done' : 'failed', JSON.stringify(r), machineId],
  );
  if (!rows[0]) return;
  await audit(db, { id: null, displayName: 'Gateway' }, r.ok ? 'write.done' : 'write.failed', 'machine', machineId,
    r.ok ? `Wrote ${rows[0].label}: ${String(r.before)} -> ${String(r.after)}` : `Did not write ${rows[0].label}: ${r.error ?? 'unknown'}`, { ...r });
}

/** Results from a gateway sync (only for this machine's requests). */
export async function applyWriteResults(db: Db, machineId: string, results: unknown): Promise<void> {
  if (!Array.isArray(results)) return;
  for (const x of results.slice(0, 100)) {
    if (!x || typeof x !== 'object') continue;
    const r = x as Partial<WriteResult>;
    if (typeof r.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(r.id) || typeof r.ok !== 'boolean') continue;
    const v = (u: unknown) => (typeof u === 'number' || typeof u === 'boolean' ? u : null);
    await finish(db, machineId, {
      id: r.id,
      ok: r.ok,
      before: v(r.before),
      after: v(r.after),
      ...(typeof r.error === 'string' ? { error: r.error.slice(0, 500) } : {}),
      at: typeof r.at === 'string' && Number.isFinite(Date.parse(r.at)) ? r.at : new Date().toISOString(),
    });
  }
}

export { badRequest };
