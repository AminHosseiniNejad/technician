import type { AlarmLogKind, AlarmPointConfig, AlarmState, AlarmTree, AlarmTreeNode, LiveSample, NodeMapping } from '@tagzon/api-contract';
import type { Db } from '../db.js';
import type { OnlineHub } from '../online/hub.js';
import type { VersionCache } from '../versionCache.js';
import { getConfigRow, mappingFor, seedLatest, statusOf, type ConfigRow } from '../online/service.js';
import {
  acknowledge,
  evaluateReading,
  initialRuntime,
  isAcknowledged,
  severityOf,
  step,
  unacknowledge,
  worstState,
  type Reading,
  type Runtime,
} from './evaluate.js';

/**
 * v0.16 alarm service. Keeps each machine's alarm tree and point states in memory (loaded on first use, persisted on
 * every state change), evaluates points on each gateway sync (every sample in order, so a short pulse within one
 * sync still raises its alarm) and on a sweep every 2 s (delays, shelving that ran out, connection lost, item budget).
 * Only Tagzon's own alarm state changes here; nothing is sent to the PLC.
 */

export interface NodeRow {
  id: string;
  machine_id: string;
  parent_id: string | null;
  kind: 'area' | 'point';
  name: string;
  guidance: string | null;
  sort: number;
  key: string | null;
  config: unknown;
}

interface Point {
  node: NodeRow;
  cfg: AlarmPointConfig;
  path: string;
  rt: Runtime;
  /** Signature of what was last persisted. */
  saved: string;
}

interface MachineAlarms {
  nodes: NodeRow[];
  paths: Map<string, string>;
  points: Map<string, Point>;
  byKey: Map<string, Point[]>;
  evaluatedAt?: number;
}

export interface LogRow {
  nodeId: string | null;
  path: string;
  key?: string | null;
  kind: AlarmLogKind;
  at: string;
  state?: AlarmState;
  severity?: string;
  status?: string;
  value?: unknown;
  user?: string;
  comment?: string;
}

const json = <T>(v: unknown): T => (typeof v === 'string' ? (JSON.parse(v) as T) : (v as T));
const SWEEP_MS = 2000;
const MACHINE_LIST_MS = 30_000;

const sig = (r: Runtime) => JSON.stringify([r.state, r.status, r.value ?? null, r.time ?? null, r.currentSeverity, r.currentStatus, r.ackBy ?? null, r.ackAt ?? null, r.pendingSince ?? null]);

export function pointConfigOf(row: Pick<NodeRow, 'config' | 'key'>): AlarmPointConfig {
  const c = json<AlarmPointConfig>(row.config) ?? ({} as AlarmPointConfig);
  return { ...c, key: row.key ?? c.key };
}

/** Paths ("Area / Sub / Point") of all nodes; parents before children, siblings by sort then name. */
export function orderNodes(rows: NodeRow[]): { ordered: NodeRow[]; paths: Map<string, string> } {
  const children = new Map<string | null, NodeRow[]>();
  const ids = new Set(rows.map((r) => r.id));
  for (const r of rows) {
    const p = r.parent_id && ids.has(r.parent_id) ? r.parent_id : null;
    if (!children.has(p)) children.set(p, []);
    children.get(p)!.push(r);
  }
  for (const list of children.values()) list.sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name));
  const ordered: NodeRow[] = [];
  const paths = new Map<string, string>();
  const walk = (parent: string | null, prefix: string, depth: number) => {
    if (depth > 50) return;
    for (const r of children.get(parent) ?? []) {
      const path = prefix ? `${prefix} / ${r.name}` : r.name;
      paths.set(r.id, path);
      ordered.push(r);
      walk(r.id, path, depth + 1);
    }
  };
  walk(null, '', 0);
  return { ordered, paths };
}

export class AlarmServer {
  private readonly cache = new Map<string, MachineAlarms>();
  private readonly loading = new Map<string, Promise<MachineAlarms>>();
  private readonly locks = new Map<string, Promise<unknown>>();
  private machinesWithPoints: { at: number; ids: string[] } = { at: 0, ids: [] };
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly db: Db,
    private readonly hub: OnlineHub,
    private readonly versions: VersionCache,
  ) {}

  /** v0.17: called with every batch of alarm log rows after it is stored (alarm notifications listen here). */
  onLogs?: (machineId: string, logs: LogRow[]) => void;

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.sweepAll().catch(() => undefined), SWEEP_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Forget a machine's cached tree (after a configuration change); the next use reloads it. */
  invalidate(machineId: string): void {
    this.cache.delete(machineId);
    this.machinesWithPoints.at = 0;
  }

  /** Run fn alone for this machine (sync, sweep and user actions never interleave). */
  private exclusive<T>(machineId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(machineId) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.catch(() => undefined);
    this.locks.set(machineId, tail);
    void tail.then(() => {
      if (this.locks.get(machineId) === tail) this.locks.delete(machineId);
    });
    return run;
  }

  async load(machineId: string): Promise<MachineAlarms> {
    const hit = this.cache.get(machineId);
    if (hit) return hit;
    let p = this.loading.get(machineId);
    if (!p) {
      p = this.read(machineId).finally(() => this.loading.delete(machineId));
      this.loading.set(machineId, p);
    }
    const m = await p;
    this.cache.set(machineId, m);
    return m;
  }

  private async read(machineId: string): Promise<MachineAlarms> {
    const { rows } = await this.db.query<NodeRow>('SELECT id, machine_id, parent_id, kind, name, guidance, sort, key, config FROM alarm_tree_nodes WHERE machine_id = $1', [machineId]);
    const states = await this.db.query<{ node_id: string; state: unknown }>('SELECT node_id, state FROM alarm_states WHERE machine_id = $1', [machineId]);
    const saved = new Map(states.rows.map((s) => [s.node_id, json<Runtime>(s.state)]));
    const { ordered, paths } = orderNodes(rows);
    const points = new Map<string, Point>();
    const byKey = new Map<string, Point[]>();
    for (const n of ordered) {
      if (n.kind !== 'point' || !n.key) continue;
      const rt = saved.get(n.id) ?? initialRuntime();
      const p: Point = { node: n, cfg: pointConfigOf(n), path: paths.get(n.id) ?? n.name, rt, saved: saved.has(n.id) ? sig(rt) : '' };
      points.set(n.id, p);
      if (!byKey.has(n.key)) byKey.set(n.key, []);
      byKey.get(n.key)!.push(p);
    }
    // after an API restart the hub is empty and OPC UA only reports changes: start from the last stored values
    if (byKey.size) await seedLatest(this.db, this.hub, machineId, [...byKey.keys()]).catch(() => undefined);
    return { nodes: ordered, paths, points, byKey };
  }

  /** Keys of all alarm points (the gateway must monitor them, also while shelved, to show the current value). */
  async pointKeys(machineId: string): Promise<string[]> {
    return [...(await this.load(machineId)).byKey.keys()];
  }

  // ---------------------------------------------------------------- evaluation

  private async context(machineId: string) {
    const row = await getConfigRow(this.db, machineId);
    const map: Map<string, NodeMapping> = row ? (await mappingFor(this.db, this.versions, row)).map : new Map();
    return { row, map };
  }

  private readingFor(machineId: string, key: string, row: ConfigRow | undefined, map: Map<string, NodeMapping>, now: number): Reading {
    if (!row) return { missing: 'no-connection' };
    if (!row.enabled || statusOf(row, now).state !== 'connected') return { missing: 'disconnected' };
    const m = map.get(key);
    if (!m) return { missing: 'not-mapped' };
    const s = this.hub.syncState(machineId);
    if (s?.checked.get(m.nodeId) === false) return { missing: 'not-in-plc' };
    const l = this.hub.get(machineId, key);
    if (!s?.sentNodes.has(m.nodeId)) return l && Date.now() - Date.parse(l.serverTime) < 60_000 ? { value: l.value, quality: l.quality } : { missing: 'not-monitored' };
    if (!l) return { missing: 'no-value' };
    return { value: l.value, quality: l.quality };
  }

  private apply(p: Point, r: Reading, now: number, at: string, logs: LogRow[]): void {
    const cfg = { latching: p.cfg.latching, delaySec: p.cfg.delaySec, enabled: p.cfg.enabled };
    const cur = evaluateReading(p.cfg.condition, r, p.rt.currentStatus);
    const { next, event } = step(p.rt, cur, cfg, now, at);
    p.rt = next;
    if (event) {
      logs.push({ nodeId: p.node.id, path: p.path, key: p.cfg.key, kind: event, at, state: next.state, severity: severityOf(next.state), status: event === 'clear' ? cur.status : next.status, value: cur.value ?? null });
    }
  }

  private async persist(machineId: string, m: MachineAlarms, logs: LogRow[]): Promise<void> {
    const changed = [...m.points.values()].filter((p) => sig(p.rt) !== p.saved);
    if (!changed.length && !logs.length) return;
    await this.db.transaction(async (tx) => {
      if (changed.length) {
        await tx.query(
          `INSERT INTO alarm_states (node_id, machine_id, state, updated_at)
           SELECT x.id, $1, x.state, now() FROM jsonb_to_recordset($2::jsonb) AS x(id uuid, state jsonb)
           WHERE EXISTS (SELECT 1 FROM alarm_tree_nodes n WHERE n.id = x.id)
           ON CONFLICT (node_id) DO UPDATE SET state = excluded.state, updated_at = now()`,
          [machineId, JSON.stringify(changed.map((p) => ({ id: p.node.id, state: p.rt })))],
        );
      }
      if (logs.length) await insertLogs(tx, machineId, logs);
    });
    for (const p of changed) p.saved = sig(p.rt);
    if (logs.length && this.onLogs) {
      try {
        this.onLogs(machineId, logs);
      } catch {
        // a notification problem never stops alarm evaluation
      }
    }
  }

  /** Called by the gateway sync after the samples are stored. */
  async onSamples(machineId: string, samples: LiveSample[]): Promise<void> {
    const m = await this.load(machineId);
    if (!m.points.size) return;
    const mine = samples.filter((s) => m.byKey.has(s.key)).sort((a, b) => a.seq - b.seq);
    await this.exclusive(machineId, async () => {
      const logs: LogRow[] = [];
      const now = Date.now();
      for (const s of mine) {
        for (const p of m.byKey.get(s.key) ?? []) this.apply(p, { value: s.value, quality: s.quality }, now, s.sourceTime ?? s.serverTime, logs);
      }
      await this.evaluateLocked(machineId, m, logs);
    });
  }

  /** Evaluate every point of a machine from the latest values (and expire shelving). */
  async evaluate(machineId: string): Promise<void> {
    const m = await this.load(machineId);
    if (!m.points.size) return;
    await this.exclusive(machineId, () => this.evaluateLocked(machineId, m, []));
  }

  private async evaluateLocked(machineId: string, m: MachineAlarms, logs: LogRow[]): Promise<void> {
    const now = Date.now();
    const at = new Date(now).toISOString();
    const { row, map } = await this.context(machineId);
    for (const p of m.points.values()) {
      if (!p.cfg.enabled && p.cfg.disabledUntil && Date.parse(p.cfg.disabledUntil) <= now) {
        p.cfg = { ...p.cfg, enabled: true };
        delete p.cfg.disabledUntil;
        await this.db.query('UPDATE alarm_tree_nodes SET config = $2::jsonb, updated_at = now() WHERE id = $1', [p.node.id, JSON.stringify(p.cfg)]);
        p.node.config = p.cfg;
        logs.push({ nodeId: p.node.id, path: p.path, key: p.cfg.key, kind: 'enable', at, user: 'Alarm service', comment: 'Shelving ended' });
      }
      const l = this.hub.get(machineId, p.cfg.key);
      const r = this.readingFor(machineId, p.cfg.key, row, map, now);
      this.apply(p, r, now, 'missing' in r || !l ? at : (l.sourceTime ?? l.serverTime), logs);
    }
    m.evaluatedAt = now;
    await this.persist(machineId, m, logs);
  }

  private async sweepAll(): Promise<void> {
    const now = Date.now();
    if (now - this.machinesWithPoints.at > MACHINE_LIST_MS) {
      const { rows } = await this.db.query<{ machine_id: string }>("SELECT DISTINCT machine_id FROM alarm_tree_nodes WHERE kind = 'point'");
      this.machinesWithPoints = { at: now, ids: rows.map((r) => r.machine_id) };
    }
    for (const id of this.machinesWithPoints.ids) await this.evaluate(id).catch(() => undefined);
  }

  // ---------------------------------------------------------------- user actions

  /** Points at or below the given nodes. */
  private pointsUnder(m: MachineAlarms, nodeIds: string[]): Point[] {
    const want = new Set(nodeIds);
    const out: Point[] = [];
    for (const p of m.points.values()) {
      let id: string | null = p.node.id;
      let guard = 0;
      while (id && guard++ < 60) {
        if (want.has(id)) {
          out.push(p);
          break;
        }
        id = m.nodes.find((n) => n.id === id)?.parent_id ?? null;
      }
    }
    return out;
  }

  async acknowledge(machineId: string, nodeIds: string[], user: string, comment: string | undefined, undo = false): Promise<number> {
    const m = await this.load(machineId);
    return this.exclusive(machineId, async () => {
      const at = new Date().toISOString();
      const logs: LogRow[] = [];
      for (const p of this.pointsUnder(m, nodeIds)) {
        if (undo) {
          const r = unacknowledge(p.rt);
          if (!r.changed) continue;
          p.rt = r.next;
          logs.push({ nodeId: p.node.id, path: p.path, key: p.cfg.key, kind: 'unack', at, state: r.next.state, severity: severityOf(r.next.state), status: r.next.status, user, comment });
        } else {
          const r = acknowledge(p.rt, user, at);
          if (!r.changed) continue;
          p.rt = r.next;
          logs.push({ nodeId: p.node.id, path: p.path, key: p.cfg.key, kind: 'ack', at, state: r.next.state, severity: severityOf(r.next.state), status: r.next.status, value: p.rt.currentValue ?? null, user, comment });
        }
      }
      await this.persist(machineId, m, logs);
      return logs.length;
    });
  }

  /** Enable, shelve (until) or disable points at or below the nodes; returns how many changed. */
  async setEnabled(machineId: string, nodeIds: string[], enabled: boolean, until: string | undefined, user: string, comment: string | undefined): Promise<number> {
    const m = await this.load(machineId);
    return this.exclusive(machineId, async () => {
      const at = new Date().toISOString();
      const logs: LogRow[] = [];
      for (const p of this.pointsUnder(m, nodeIds)) {
        const cfg: AlarmPointConfig = { ...p.cfg, enabled };
        if (!enabled && until) cfg.disabledUntil = until;
        else delete cfg.disabledUntil;
        if (cfg.enabled === p.cfg.enabled && cfg.disabledUntil === p.cfg.disabledUntil) continue;
        await this.db.query('UPDATE alarm_tree_nodes SET config = $2::jsonb, updated_at = now() WHERE id = $1', [p.node.id, JSON.stringify(cfg)]);
        p.cfg = cfg;
        p.node.config = cfg;
        logs.push({ nodeId: p.node.id, path: p.path, key: p.cfg.key, kind: enabled ? 'enable' : until ? 'shelve' : 'disable', at, user, comment: until ? `${comment ? `${comment} ` : ''}(until ${until})` : comment });
      }
      await this.persist(machineId, m, logs);
      return logs.length;
    });
  }

  // ---------------------------------------------------------------- view

  async tree(machineId: string): Promise<AlarmTree> {
    const m = await this.load(machineId);
    const row = await getConfigRow(this.db, machineId);
    const connected = !!row && row.enabled && statusOf(row).state === 'connected';
    const { map } = row ? await mappingFor(this.db, this.versions, row) : { map: new Map<string, NodeMapping>() };
    const display = (p: Point): AlarmState => (p.cfg.enabled ? p.rt.state : 'OK');
    const nodes: AlarmTreeNode[] = m.nodes.map((n) => {
      const base: AlarmTreeNode = { id: n.id, machineId, parentId: n.parent_id, kind: n.kind, name: n.name, path: m.paths.get(n.id) ?? n.name, sort: n.sort, state: 'OK' };
      if (n.guidance) base.guidance = n.guidance;
      const p = m.points.get(n.id);
      if (n.kind === 'point' && p) {
        base.point = { ...p.cfg, label: map.get(p.cfg.key)?.label ?? p.cfg.key };
        base.state = display(p);
        base.live = { ...p.rt };
      }
      return base;
    });
    // areas: worst state below and counts
    const byId = new Map(nodes.map((n) => [n.id, n]));
    for (const n of nodes) if (n.kind === 'area') n.counts = { points: 0, active: 0, acknowledged: 0, disabled: 0 };
    let summaryState: AlarmState = 'OK';
    const summary = { points: 0, active: 0, acknowledged: 0, disabled: 0 };
    for (const p of m.points.values()) {
      const st = display(p);
      const add = (c: { points: number; active: number; acknowledged: number; disabled: number }) => {
        c.points++;
        if (!p.cfg.enabled) c.disabled++;
        else if (st !== 'OK') {
          if (isAcknowledged(st)) c.acknowledged++;
          else c.active++;
        }
      };
      add(summary);
      summaryState = worstState([summaryState, st]);
      let parent = p.node.parent_id ? byId.get(p.node.parent_id) : undefined;
      let guard = 0;
      while (parent && guard++ < 60) {
        add(parent.counts!);
        parent.state = worstState([parent.state, st]);
        parent = parent.parentId ? byId.get(parent.parentId) : undefined;
      }
    }
    const out: AlarmTree = { machineId, nodes, connected, summary: { ...summary, state: summaryState } };
    if (m.evaluatedAt) out.evaluatedAt = new Date(m.evaluatedAt).toISOString();
    return out;
  }
}

export async function insertLogs(db: Db, machineId: string, logs: LogRow[]): Promise<void> {
  if (!logs.length) return;
  await db.query(
    `INSERT INTO alarm_log (machine_id, node_id, path, key, kind, at, state, severity, status, value, user_name, comment)
     SELECT $1, x.node_id, x.path, x.key, x.kind, x.at, x.state, x.severity, x.status, x.value, x.user_name, x.comment
     FROM jsonb_to_recordset($2::jsonb) AS x(node_id uuid, path text, key text, kind text, at timestamptz, state text, severity text, status text, value jsonb, user_name text, comment text)`,
    [
      machineId,
      JSON.stringify(
        logs.map((l) => ({
          node_id: l.nodeId,
          path: l.path,
          key: l.key ?? null,
          kind: l.kind,
          at: l.at,
          state: l.state ?? null,
          severity: l.severity ?? null,
          status: l.status ?? null,
          value: l.value === undefined ? null : l.value,
          user_name: l.user ?? null,
          comment: l.comment ?? null,
        })),
      ),
    ],
  );
}
