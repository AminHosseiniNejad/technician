import { plcAlarms, type RaisedAlarm } from '../assistant/events.js';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type {
  GatewayInstructions,
  GatewayStatus,
  GatewaySync,
  LiveSample,
  LiveValue,
  NodeMapping,
  OnlineConfig,
  OnlineConfigInput,
  OnlineProtocol,
  PlcEvent,
} from '@technician/api-contract';
import { alarmCards, cone } from '@technician/analysis';
import type { Db } from '../db.js';
import { badRequest } from '../errors.js';
import type { VersionCache, LoadedVersion } from '../versionCache.js';
import { latestDatasetId, loadRecords, toHmiInputs, type AlarmResults } from '../alarmStore.js';
import { nodeMapFor } from './nodeMap.js';
import { checksumKeysIn, trackChecksums } from '../programSync.js';
import type { Latest, OnlineHub } from './hub.js';
import { applyWriteResults, gatewayWrites, writeInterestKeys } from '../write/service.js';
import type { AlarmServer } from '../alarmTree/server.js';
import type { Archiver } from '../archiver/archiver.js';

/** A gateway not heard from for this long is shown as "waiting-for-gateway". */
export const STALE_MS = 15_000;
export const MAX_ROWS_PER_SYNC = 5000;
/** Top alarms (by occurrences in the latest dataset) whose cone leaves are subscribed when there is room. */
const ALARM_CONES = 5;

export interface ConfigRow {
  machine_id: string;
  enabled: boolean;
  /** v0.8; rows from before default to 'opcua'. */
  protocol?: string | null;
  endpoint_url: string;
  username: string | null;
  sampling_ms: number;
  max_items: number;
  retention_days: number;
  version_id: string | null;
  gateway_id: string;
  token_hash: string;
  approved_thumbprint: string | null;
  last_status: unknown;
  last_seen: unknown;
  last_ack_seq: string | number;
}

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : new Date(String(d)).toISOString());
const json = <T>(v: unknown): T => (typeof v === 'string' ? (JSON.parse(v) as T) : (v as T));

export const newGatewayToken = () => randomBytes(32).toString('base64url');
export const newGatewayId = () => `gw-${randomBytes(6).toString('hex')}`;
export const gatewayTokenHash = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex');

/** Constant-time comparison of two hex SHA-256 digests. */
export function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  if (x.length !== 32 || y.length !== 32) {
    timingSafeEqual(Buffer.alloc(32), Buffer.alloc(32));
    return false;
  }
  return timingSafeEqual(x, y);
}

export async function getConfigRow(db: Db, machineId: string): Promise<ConfigRow | undefined> {
  const { rows } = await db.query<ConfigRow>('SELECT * FROM online_configs WHERE machine_id = $1', [machineId]);
  return rows[0];
}

const PROTOCOLS: OnlineProtocol[] = ['opcua', 'webapi', 's7'];
export const protocolOf = (row: Pick<ConfigRow, 'protocol'> | undefined): OnlineProtocol =>
  PROTOCOLS.includes(row?.protocol as OnlineProtocol) ? (row!.protocol as OnlineProtocol) : 'opcua';

const ENDPOINT: Record<OnlineProtocol, { re: RegExp; example: string }> = {
  opcua: { re: /^opc\.tcp:\/\/[^\s/]+(:\d+)?(\/\S*)?$/i, example: 'opc.tcp://host:4840' },
  webapi: { re: /^https:\/\/[^\s/?#]+(:\d+)?\/?$/i, example: 'https://192.168.0.1' },
  s7: { re: /^s7:\/\/[^\s/?#:]+(:\d+)?\/?(\?(rack=\d{1,2}|slot=\d{1,2})(&(rack=\d{1,2}|slot=\d{1,2}))?)?$/i, example: 's7://192.168.0.1?rack=0&slot=2' },
};

/** Rack and slot of an s7:// endpoint (defaults rack 0, slot 1 as on an S7-1200/1500; S7-300 CPUs sit in slot 2). */
export function s7RackSlot(endpointUrl: string): { rack: number; slot: number } {
  const q = new URLSearchParams(endpointUrl.split('?')[1] ?? '');
  return { rack: Number(q.get('rack') ?? 0), slot: Number(q.get('slot') ?? 1) };
}

/** Clean an OnlineConfigInput; defaults from the contract. */
export function cleanConfigInput(body: Partial<OnlineConfigInput> | undefined, before?: ConfigRow) {
  const b = body ?? {};
  if (typeof b.enabled !== 'boolean' && b.enabled !== undefined) throw badRequest('enabled must be true or false');
  if (b.protocol !== undefined && !PROTOCOLS.includes(b.protocol)) throw badRequest(`protocol must be one of ${PROTOCOLS.join(', ')}`);
  const protocol: OnlineProtocol = b.protocol ?? protocolOf(before);
  // s7 is unencrypted and has no login: the admin must say so explicitly when choosing it.
  if (protocol === 's7' && protocolOf(before) !== 's7' && b.acknowledgeUnencrypted !== true) {
    throw badRequest('S7comm (PUT/GET) is unencrypted and has no login: confirm with acknowledgeUnencrypted: true');
  }
  const endpointUrl = typeof b.endpointUrl === 'string' ? b.endpointUrl.trim() : before?.endpoint_url;
  if (!endpointUrl || !ENDPOINT[protocol].re.test(endpointUrl) || endpointUrl.length > 300) {
    throw badRequest(`endpointUrl must look like ${ENDPOINT[protocol].example}`);
  }
  if (protocol === 's7') {
    const { rack, slot } = s7RackSlot(endpointUrl);
    if (rack > 7 || slot < 0 || slot > 31) throw badRequest('rack must be 0..7 and slot 0..31');
  }
  const int = (v: unknown, name: string, min: number, max: number, def: number) => {
    if (v === undefined || v === null) return def;
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) throw badRequest(`${name} must be a whole number from ${min} to ${max}`);
    return n;
  };
  let username: string | null = before?.username ?? null;
  if (b.username !== undefined) {
    if (b.username !== null && typeof b.username !== 'string') throw badRequest('username must be text');
    username = (b.username ?? '').trim().slice(0, 200) || null;
  }
  if (protocol === 's7') username = null;
  return {
    enabled: b.enabled ?? before?.enabled ?? false,
    protocol,
    endpointUrl,
    username,
    samplingMs: int(b.samplingMs, 'samplingMs', 100, 60_000, before?.sampling_ms ?? 1000),
    maxItems: int(b.maxItems, 'maxItems', 1, 10_000, before?.max_items ?? 200),
    retentionDays: int(b.retentionDays, 'retentionDays', 7, 30, before?.retention_days ?? 7),
  };
}

// ---------------------------------------------------------------- status and config view

export function statusOf(row: ConfigRow, now = Date.now()): GatewayStatus {
  const st = row.last_status ? json<GatewayStatus & { droppedRows?: number }>(row.last_status) : undefined;
  const lastSeen = row.last_seen ? Date.parse(iso(row.last_seen)) : undefined;
  if (!st || lastSeen === undefined) {
    return { state: row.enabled ? 'waiting-for-gateway' : 'disabled', missingNodes: [], writableNodes: [], subscribedItems: 0, backlog: 0 };
  }
  const out: GatewayStatus & { droppedRows?: number } = {
    ...st,
    missingNodes: Array.isArray(st.missingNodes) ? st.missingNodes : [],
    writableNodes: Array.isArray(st.writableNodes) ? st.writableNodes : [],
    subscribedItems: Number(st.subscribedItems) || 0,
    backlog: Number(st.backlog) || 0,
    lastSeenAt: new Date(lastSeen).toISOString(),
  };
  if (out.serverCertificate) out.serverCertificate = { ...out.serverCertificate, approved: !!row.approved_thumbprint && row.approved_thumbprint === out.serverCertificate.thumbprint };
  if (now - lastSeen > STALE_MS) {
    out.state = 'waiting-for-gateway';
    out.error = `Gateway not heard from since ${out.lastSeenAt}`;
  } else if (!row.enabled && out.state !== 'stopped-locally') out.state = 'disabled';
  return out;
}

export async function resolveVersionId(db: Db, row: Pick<ConfigRow, 'machine_id' | 'version_id'>): Promise<string | undefined> {
  if (row.version_id) return row.version_id;
  const { rows } = await db.query<{ id: string }>('SELECT id FROM program_versions WHERE machine_id = $1 ORDER BY seq DESC LIMIT 1', [row.machine_id]);
  return rows[0]?.id;
}

export async function toOnlineConfig(db: Db, row: ConfigRow, gatewayToken?: string): Promise<OnlineConfig> {
  const out: OnlineConfig = {
    machineId: row.machine_id,
    enabled: row.enabled,
    protocol: protocolOf(row),
    endpointUrl: row.endpoint_url,
    username: row.username ?? undefined,
    samplingMs: row.sampling_ms,
    maxItems: row.max_items,
    retentionDays: row.retention_days,
    securityMode: protocolOf(row) === 'opcua' ? 'SignAndEncrypt' : protocolOf(row) === 'webapi' ? 'TLS' : 'None',
    versionId: await resolveVersionId(db, row),
    gatewayId: row.gateway_id,
    status: statusOf(row),
  };
  if (gatewayToken) out.gatewayToken = gatewayToken;
  return out;
}

// ---------------------------------------------------------------- node mapping

export interface MappingContext {
  version?: LoadedVersion;
  map: Map<string, NodeMapping>;
}

export async function mappingFor(db: Db, versions: VersionCache, row: Pick<ConfigRow, 'machine_id' | 'version_id'> & Partial<Pick<ConfigRow, 'protocol'>>): Promise<MappingContext> {
  const vid = await resolveVersionId(db, row);
  if (!vid) return { map: new Map() };
  const version = await versions.get(vid);
  return { version, map: nodeMapFor(version.model, protocolOf(row)) };
}

/** Node mapping for a machine without an online connection (latest version). */
export async function mappingForMachine(db: Db, versions: VersionCache, machineId: string): Promise<MappingContext> {
  const row = await getConfigRow(db, machineId);
  return mappingFor(db, versions, row ?? { machine_id: machineId, version_id: null });
}

// ---------------------------------------------------------------- live values

export const NOT_MAPPED = 'Bad_NotMapped';
export const NO_VALUE = 'Bad_WaitingForInitialData';

/** Fill the hub with the last stored value of keys it does not know yet (after an API restart). */
export async function seedLatest(db: Db, hub: OnlineHub, machineId: string, keys: string[]): Promise<void> {
  const unknown = keys.filter((k) => !hub.get(machineId, k));
  if (!unknown.length) return;
  const { rows } = await db.query<{ key: string; value: unknown; quality: string; source_time: unknown; server_time: unknown; seq: string | number }>(
    `SELECT DISTINCT ON (key) key, value, quality, source_time, server_time, seq FROM samples
     WHERE machine_id = $1 AND key = ANY($2::text[]) ORDER BY key, t DESC, seq DESC`,
    [machineId, unknown],
  );
  for (const r of rows) {
    hub.seed(machineId, r.key, {
      value: json<LiveSample['value']>(r.value) ?? null,
      quality: r.quality,
      sourceTime: r.source_time ? iso(r.source_time) : undefined,
      serverTime: iso(r.server_time),
      seq: Number(r.seq),
    });
  }
}

export function liveValue(hub: OnlineHub, machineId: string, map: Map<string, NodeMapping>, key: string, now = Date.now()): LiveValue {
  const m = map.get(key);
  if (!m) return { key, value: null, quality: NOT_MAPPED, ageMs: 0 };
  const l: Latest | undefined = hub.get(machineId, key);
  if (!l) return { key, value: null, quality: NO_VALUE, ageMs: 0 };
  const v: LiveValue = { key, value: l.value, quality: l.quality, ageMs: hub.ageMs(machineId, m.nodeId, l, now) };
  if (l.sourceTime) v.sourceTime = l.sourceTime;
  return v;
}

export function parseKeys(raw: string | undefined, max = 500): string[] {
  const keys = [...new Set((raw ?? '').split(',').map((k) => k.trim()).filter(Boolean))];
  if (keys.length > max) throw badRequest(`At most ${max} keys`);
  for (const k of keys) if (k.length > 500) throw badRequest('Key too long');
  return keys;
}

// ---------------------------------------------------------------- gateway sync

export interface SyncDeps {
  db: Db;
  versions: VersionCache;
  hub: OnlineHub;
  alarmResults: AlarmResults;
  /** v0.16 alarm service (alarm tree): evaluates its points on every sync; its keys are always monitored. */
  alarmServer?: AlarmServer;
  /** v0.16 archiver: stores archived values from every sync; its keys are always monitored. */
  archiver?: Archiver;
}

const ISO_OK = (s: unknown): s is string => typeof s === 'string' && s.length < 64 && Number.isFinite(Date.parse(s));
const SEQ_OK = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

function cleanSamples(list: unknown): LiveSample[] {
  if (!Array.isArray(list)) return [];
  const out: LiveSample[] = [];
  for (const s of list as Partial<LiveSample>[]) {
    if (!s || !SEQ_OK(s.seq) || typeof s.key !== 'string' || !s.key || s.key.length > 500 || !ISO_OK(s.serverTime)) continue;
    let value = s.value ?? null;
    if (typeof value === 'string' && value.length > 4000) value = value.slice(0, 4000);
    if (typeof value === 'number' && !Number.isFinite(value)) value = null;
    if (value !== null && !['boolean', 'number', 'string'].includes(typeof value)) value = JSON.stringify(value);
    out.push({
      seq: s.seq,
      key: s.key,
      sourceTime: ISO_OK(s.sourceTime) ? s.sourceTime : undefined,
      serverTime: s.serverTime,
      value,
      quality: typeof s.quality === 'string' && s.quality ? s.quality.slice(0, 100) : 'Uncertain',
    });
  }
  return out;
}

function cleanEvents(list: unknown): PlcEvent[] {
  if (!Array.isArray(list)) return [];
  const out: PlcEvent[] = [];
  for (const e of list as Partial<PlcEvent>[]) {
    if (!e || !SEQ_OK(e.seq) || !ISO_OK(e.sourceTime) || !ISO_OK(e.serverTime)) continue;
    out.push({
      seq: e.seq,
      kind: e.kind === 'diagnostic' ? 'diagnostic' : 'alarm',
      id: String(e.id ?? 'event').slice(0, 200),
      text: String(e.text ?? '').slice(0, 2000),
      severity: typeof e.severity === 'number' && Number.isFinite(e.severity) ? Math.round(e.severity) : undefined,
      state: e.state === 'raised' || e.state === 'cleared' || e.state === 'acked' ? e.state : undefined,
      sourceTime: e.sourceTime,
      serverTime: e.serverTime,
      hardwareId: typeof e.hardwareId === 'string' ? e.hardwareId.slice(0, 200) : undefined,
    });
  }
  return out;
}

function cleanStatus(s: unknown): GatewayStatus {
  const st = (s && typeof s === 'object' ? s : {}) as Partial<GatewayStatus> & Record<string, unknown>;
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, 10_000).map((x) => (x as string).slice(0, 500)) : []);
  const states = ['disabled', 'waiting-for-gateway', 'connecting', 'connected', 'error', 'stopped-locally'];
  const out: GatewayStatus & { droppedRows?: number } = {
    state: states.includes(String(st.state)) ? (st.state as GatewayStatus['state']) : 'error',
    gatewayVersion: typeof st.gatewayVersion === 'string' ? st.gatewayVersion.slice(0, 50) : undefined,
    missingNodes: strings(st.missingNodes),
    writableNodes: strings(st.writableNodes),
    subscribedItems: Number(st.subscribedItems) || 0,
    overload: st.overload === true || undefined,
    backlog: Number(st.backlog) || 0,
    certificateExpiresSoon: typeof st.certificateExpiresSoon === 'boolean' ? st.certificateExpiresSoon : undefined,
    error: typeof st.error === 'string' ? st.error.slice(0, 1000) : undefined,
    warnings: Array.isArray(st.warnings) ? strings(st.warnings).slice(0, 20) : undefined,
  };
  const c = st.serverCertificate;
  if (c && typeof c === 'object' && typeof c.thumbprint === 'string') {
    out.serverCertificate = {
      thumbprint: c.thumbprint.toLowerCase().slice(0, 128),
      subject: String(c.subject ?? '').slice(0, 500),
      notAfter: String(c.notAfter ?? ''),
      approved: c.approved === true,
    };
  }
  if (typeof st.droppedRows === 'number') out.droppedRows = st.droppedRows;
  return out;
}

/**
 * Store one gateway sync idempotently and answer with the instructions.
 * ackSeq = the highest sequence number stored so far for this gateway (the gateway sends its oldest
 * unacknowledged rows first and contiguously, so everything up to it is stored); re-delivered rows are
 * ignored by the UNIQUE (machine, gateway, seq) constraint.
 */
export async function handleSync(deps: SyncDeps, row: ConfigRow, body: GatewaySync): Promise<GatewayInstructions> {
  const { db, hub } = deps;
  const samples = cleanSamples(body.samples).slice(0, MAX_ROWS_PER_SYNC);
  const events = cleanEvents(body.events).slice(0, MAX_ROWS_PER_SYNC);
  const status = cleanStatus(body.status);
  const maxSeq = Math.max(0, ...samples.map((s) => s.seq), ...events.map((e) => e.seq));

  const ack = await db.transaction(async (tx) => {
    if (samples.length) {
      await tx.query(
        `INSERT INTO samples (machine_id, gateway_id, seq, key, t, source_time, server_time, value, quality)
         SELECT $1, $2, x.seq, x.key, coalesce(x.st, x.rt), x.st, x.rt, x.value, x.quality
         FROM jsonb_to_recordset($3::jsonb) AS x(seq bigint, key text, st timestamptz, rt timestamptz, value jsonb, quality text)
         ON CONFLICT (machine_id, gateway_id, seq) DO NOTHING`,
        [row.machine_id, row.gateway_id, JSON.stringify(samples.map((s) => ({ seq: s.seq, key: s.key, st: s.sourceTime ?? null, rt: s.serverTime, value: s.value, quality: s.quality })))],
      );
    }
    if (events.length) {
      await tx.query(
        `INSERT INTO plc_events (machine_id, gateway_id, seq, kind, event_id, text, severity, state, hardware_id, source_time, server_time)
         SELECT $1, $2, x.seq, x.kind, x.id, x.text, x.severity, x.state, x.hw, x.st, x.rt
         FROM jsonb_to_recordset($3::jsonb) AS x(seq bigint, kind text, id text, text text, severity int, state text, hw text, st timestamptz, rt timestamptz)
         ON CONFLICT (machine_id, gateway_id, seq) DO NOTHING`,
        [
          row.machine_id,
          row.gateway_id,
          JSON.stringify(events.map((e) => ({ seq: e.seq, kind: e.kind, id: e.id, text: e.text, severity: e.severity ?? null, state: e.state ?? null, hw: e.hardwareId ?? null, st: e.sourceTime, rt: e.serverTime }))),
        ],
      );
    }
    const { rows } = await tx.query<{ last_ack_seq: string | number }>(
      `UPDATE online_configs SET last_status = $2::jsonb, last_seen = now(), last_ack_seq = greatest(last_ack_seq, $3)
       WHERE machine_id = $1 RETURNING last_ack_seq`,
      [row.machine_id, JSON.stringify({ ...status, lastSeenAt: undefined }), maxSeq],
    );
    return Number(rows[0]?.last_ack_seq ?? maxSeq);
  });

  hub.publish(row.machine_id, samples);
  for (const e of events)
    if (e.kind === 'alarm' && e.state === 'raised')
      plcAlarms.emit('raised', { machineId: row.machine_id, seq: e.seq, id: e.id, text: e.text, severity: e.severity, sourceTime: e.sourceTime } satisfies RaisedAlarm);
  const state = hub.recordSync(row.machine_id, status.state === 'connected', status.missingNodes);
  // v0.6 drift check: checksum readings (the nodes sent last time are the ones the gateway monitors now).
  try {
    await trackChecksums(deps, row, samples, status, new Set(state.sentNodes));
  } catch (err) {
    // Never lose the sync (and its ack) over the drift check; the next sync tries again.
    process.emitWarning(`drift check failed for machine ${row.machine_id}: ${(err as Error).message}`);
  }
  // v0.16: archive the values with an archive policy, then evaluate the alarm tree (both after the samples are
  // stored and acknowledged; a failure here never loses the sync)
  if (deps.archiver && samples.length) {
    try {
      await deps.archiver.ingest(row.machine_id, samples);
    } catch (err) {
      process.emitWarning(`archiver failed for machine ${row.machine_id}: ${(err as Error).message}`);
    }
  }
  if (deps.alarmServer) {
    try {
      await deps.alarmServer.onSamples(row.machine_id, samples);
    } catch (err) {
      process.emitWarning(`alarm service failed for machine ${row.machine_id}: ${(err as Error).message}`);
    }
  }
  // v0.12: what the gateway's writer did since the last sync
  try {
    await applyWriteResults(deps.db, row.machine_id, (body as { writeResults?: unknown }).writeResults);
  } catch (err) {
    process.emitWarning(`write results failed for machine ${row.machine_id}: ${(err as Error).message}`);
  }
  const instr = await buildInstructions(deps, { ...row, last_ack_seq: ack });
  state.sentNodes = new Set(instr.nodes.map((n) => n.nodeId));
  return instr;
}

// ---------------------------------------------------------------- interest -> instructions

/** Alarm cards of a machine's version, with HMI alarms and occurrence counts of the latest alarm dataset when there is one. */
export async function machineAlarmCards(deps: Pick<SyncDeps, 'db' | 'alarmResults'>, machineId: string, version: LoadedVersion) {
  const id = await latestDatasetId(deps.db, machineId);
  if (!id) return alarmCards(version.model);
  const [{ hmiAlarms }, loaded] = await Promise.all([loadRecords(deps.db, id, ['hmi-alarms']), deps.alarmResults.get(id)]);
  return alarmCards(version.model, toHmiInputs(hmiAlarms), loaded?.counts);
}

const coneCache = new Map<string, { at: number; keys: string[] }>();

/** Cone leaves of the machine's most frequent alarms (latest alarm dataset), cached for 5 minutes. */
async function alarmConeKeys(deps: SyncDeps, machineId: string, version: LoadedVersion): Promise<string[]> {
  const cacheKey = `${machineId}|${version.id}`;
  const hit = coneCache.get(cacheKey);
  if (hit && Date.now() - hit.at < 300_000) return hit.keys;
  let keys: string[] = [];
  try {
    // most frequent first (latest alarm dataset); without a dataset the program's alarms in their order (v0.9)
    const cards = (await machineAlarmCards(deps, machineId, version))
      .filter((c) => c.trigger)
      .sort((a, b) => b.occurrences - a.occurrences)
      .slice(0, ALARM_CONES);
    const set = new Set<string>();
    for (const c of cards) {
      set.add(c.trigger!.key);
      for (const l of cone(version.model, c.trigger!.key, 4).leaves) set.add(l.key);
    }
    keys = [...set];
  } catch {
    keys = [];
  }
  coneCache.set(cacheKey, { at: Date.now(), keys });
  return keys;
}

/** Keys wanted now, in priority order: open views > trends > alarm cones (checksum nodes come first, see buildInstructions). */
export async function interestKeys(deps: SyncDeps, machineId: string, version?: LoadedVersion): Promise<string[]> {
  const views = deps.hub.viewKeys(machineId);
  const { rows } = await deps.db.query<{ key: string }>('SELECT key FROM trend_defs WHERE machine_id = $1 ORDER BY created_at', [machineId]);
  const alarms = version ? await alarmConeKeys(deps, machineId, version) : [];
  return [...new Set([...views, ...rows.map((r) => r.key), ...alarms])];
}

export async function buildInstructions(deps: SyncDeps, row: ConfigRow): Promise<GatewayInstructions> {
  const instr: GatewayInstructions = {
    ackSeq: Number(row.last_ack_seq) || 0,
    protocol: protocolOf(row),
    endpointUrl: row.endpoint_url,
    samplingMs: row.sampling_ms,
    nodes: [],
    enabled: row.enabled,
  };
  if (row.username) instr.username = row.username;
  if (row.approved_thumbprint) instr.approvedThumbprint = row.approved_thumbprint;
  if (!row.enabled) return instr;
  const ctx = await mappingFor(deps.db, deps.versions, row);
  const seen = new Set<string>();
  // v0.6: the program checksum nodes are always monitored, ahead of everything else; v0.12: then the write enable
  // bit and the allow-listed values, so their current value is known when someone asks to write.
  const writeKeys = await writeInterestKeys(deps.db, row.machine_id);
  // v0.16: then alarm points and archived values (always monitored), then open views, trends and alarm cones
  const serviceKeys = [...((await deps.alarmServer?.pointKeys(row.machine_id)) ?? []), ...((await deps.archiver?.archivedKeys(row.machine_id)) ?? [])];
  for (const key of [...checksumKeysIn(ctx.map), ...writeKeys, ...serviceKeys, ...(await interestKeys(deps, row.machine_id, ctx.version))]) {
    const m = ctx.map.get(key);
    if (!m || seen.has(m.nodeId)) continue;
    seen.add(m.nodeId);
    instr.nodes.push({ nodeId: m.nodeId, key: m.key });
    if (instr.nodes.length >= row.max_items) break;
  }
  if (writeKeys.length) {
    const writes = await gatewayWrites(deps, row);
    if (writes.length) instr.writes = writes;
  }
  return instr;
}

// ---------------------------------------------------------------- retention

/** Delete raw samples older than each machine's retention (7 days when the connection was deleted). */
export async function applyRetention(db: Db): Promise<number> {
  const { rows } = await db.query<{ n: string | number }>(
    `WITH d AS (
       DELETE FROM samples s
       WHERE s.t < now() - make_interval(days => coalesce((SELECT c.retention_days FROM online_configs c WHERE c.machine_id = s.machine_id), 7))
       RETURNING 1
     ) SELECT count(*) AS n FROM d`,
  );
  return Number(rows[0]?.n ?? 0);
}
