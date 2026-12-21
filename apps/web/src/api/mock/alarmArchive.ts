/**
 * Mock of the v0.16 alarm tree and archiver routes. Alarm points read the simulated PLC (./plcSim) whenever the tree
 * is fetched and follow the same rules as the API (latching, acknowledge, shelve); the archive returns the simulated
 * trend series. Machine m1 starts with a small tree and three archived values.
 */
import type {
  AlarmCondition,
  AlarmLogEntry,
  AlarmNotification,
  AlarmRecipient,
  AlarmPointConfig,
  AlarmPointState,
  AlarmSeverity,
  AlarmState,
  AlarmTree,
  AlarmTreeNode,
  ArchiveMethod,
  ArchivePv,
  NodeMapping,
  User,
} from '@tagzon/api-contract';
import { ApiRequestError, type Api } from '../client';
import { simSample } from './plcSim';

type AlarmArchiveApi = Pick<
  Api,
  | 'alarmTree'
  | 'createAlarmNode'
  | 'updateAlarmNode'
  | 'deleteAlarmNode'
  | 'importAlarms'
  | 'ackAlarms'
  | 'unackAlarms'
  | 'enableAlarms'
  | 'alarmLog'
  | 'alarmLogCsvUrl'
  | 'archiveOverview'
  | 'addArchivePvs'
  | 'updateArchivePv'
  | 'setArchivePvPaused'
  | 'deleteArchivePv'
  | 'archiveData'
  | 'archiveCsvUrl'
  | 'alarmNotify'
  | 'addAlarmRecipient'
  | 'updateAlarmRecipient'
  | 'removeAlarmRecipient'
  | 'testAlarmRecipient'
>;

export interface AlarmArchiveDeps {
  needUser: () => User;
  needAdmin: () => User;
  delay: (ms?: number) => Promise<unknown>;
  notFound: (what: string) => ApiRequestError;
  nodeMappings: Api['nodeMappings'];
  samples: Api['samples'];
}

interface MockNode {
  id: string;
  machineId: string;
  parentId: string | null;
  kind: 'area' | 'point';
  name: string;
  guidance?: string;
  sort: number;
  point?: AlarmPointConfig;
  rt: AlarmPointState;
}

const ORDER: AlarmState[] = ['OK', 'MINOR_ACK', 'MAJOR_ACK', 'INVALID_ACK', 'UNDEFINED_ACK', 'MINOR', 'MAJOR', 'INVALID', 'UNDEFINED'];
const SEV: AlarmSeverity[] = ['OK', 'MINOR', 'MAJOR', 'INVALID', 'UNDEFINED'];
const sevOf = (s: AlarmState) => s.replace('_ACK', '') as AlarmSeverity;
const acked = (s: AlarmState) => s.endsWith('_ACK');
const stateOf = (s: AlarmSeverity, ack: boolean): AlarmState => (s === 'OK' ? 'OK' : ((ack ? `${s}_ACK` : s) as AlarmState));
const worst = (a: AlarmState, b: AlarmState) => (ORDER.indexOf(b) > ORDER.indexOf(a) ? b : a);
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);

function evaluate(c: AlarmCondition, value: unknown, quality: string): { severity: AlarmSeverity; status: string } {
  if (!quality.startsWith('Good')) return { severity: quality === 'Bad_NotMapped' ? 'UNDEFINED' : 'INVALID', status: quality === 'Bad_NotMapped' ? 'Not mapped to a PLC node' : `Bad quality (${quality})` };
  if (c.kind === 'bool') return value === c.alarmWhen ? { severity: c.severity, status: 'STATE_ALARM' } : { severity: 'OK', status: 'NO_ALARM' };
  const v = typeof value === 'number' ? value : Number(value);
  if (c.hihi !== undefined && v >= c.hihi) return { severity: 'MAJOR', status: 'HIHI_ALARM' };
  if (c.lolo !== undefined && v <= c.lolo) return { severity: 'MAJOR', status: 'LOLO_ALARM' };
  if (c.hi !== undefined && v >= c.hi) return { severity: 'MINOR', status: 'HIGH_ALARM' };
  if (c.lo !== undefined && v <= c.lo) return { severity: 'MINOR', status: 'LOW_ALARM' };
  return { severity: 'OK', status: 'NO_ALARM' };
}

export function createAlarmArchive(d: AlarmArchiveDeps): { api: AlarmArchiveApi } {
  const nodes: MockNode[] = [];
  const log: AlarmLogEntry[] = [];
  const pvs: Omit<ArchivePv, 'status'>[] = [];
  // v0.17 demo: recipients are kept, but nothing is sent (no mail server or SMS provider in the demo)
  const recipients: AlarmRecipient[] = [];
  const sentLog: (AlarmNotification & { machineId: string })[] = [];
  let logId = 1;
  let seeded = false;

  const pathOf = (n: MockNode): string => {
    const parent = n.parentId ? nodes.find((x) => x.id === n.parentId) : undefined;
    return parent ? `${pathOf(parent)} / ${n.name}` : n.name;
  };
  const addLog = (n: MockNode, e: Partial<AlarmLogEntry>) =>
    log.unshift({ id: logId++, machineId: n.machineId, nodeId: n.id, path: pathOf(n), key: n.point?.key, kind: 'alarm', at: new Date().toISOString(), ...e });

  function seed() {
    if (seeded) return;
    seeded = true;
    const area = (name: string, parentId: string | null = null, sort = 0): MockNode => {
      const n: MockNode = { id: uid(), machineId: 'm1', parentId, kind: 'area', name, sort, rt: { state: 'OK', currentSeverity: 'OK', status: 'NO_ALARM', currentStatus: 'NO_ALARM' } };
      nodes.push(n);
      return n;
    };
    const point = (parent: MockNode, name: string, key: string, condition: AlarmCondition, guidance?: string, latching = true) =>
      nodes.push({
        id: uid(),
        machineId: 'm1',
        parentId: parent.id,
        kind: 'point',
        name,
        guidance,
        sort: nodes.length,
        point: { key, condition, latching, delaySec: 0, enabled: true },
        rt: { state: 'OK', currentSeverity: 'OK', status: 'NO_ALARM', currentStatus: 'NO_ALARM' },
      });
    const line = area('Line 2');
    const conveyor = area('Conveyor', line.id, 0);
    const tank = area('Tank', line.id, 1);
    point(conveyor, 'Motor 1 fault', 'tag:Motor1_Fault', { kind: 'bool', alarmWhen: true, severity: 'MAJOR' }, 'Check the motor protection switch -Q1 and the feedback contact.');
    point(conveyor, 'Emergency stop', 'tag:EStop_OK', { kind: 'bool', alarmWhen: false, severity: 'MAJOR' }, 'Find the pressed E-stop, release it, then reset at the panel.');
    point(tank, 'Level high', 'tag:Level_High', { kind: 'bool', alarmWhen: true, severity: 'MINOR' }, undefined, false);
    point(tank, 'Level (raw)', 'tag:Level_Raw', { kind: 'limits', hi: 24_000, hihi: 26_500, hysteresis: 300 }, 'Open the drain valve if the level keeps rising.', false);
    const now = new Date(Date.now() - 6 * 86_400_000).toISOString();
    for (const [key, label, method, periodMs] of [
      ['tag:Level_Raw', 'Level_Raw (%IW64)', 'monitor', 10_000],
      ['tag:Speed_Actual', 'Speed_Actual (%IW66)', 'scan', 5_000],
      ['tag:Motor1_Run', 'Motor1_Run (%Q0.0)', 'monitor', 10_000],
    ] as [string, string, ArchiveMethod, number][]) {
      pvs.push({ id: uid(), machineId: 'm1', key, label, method, periodMs, deadband: 0, rawDays: 365, rollupDays: 3650, paused: false, createdAt: now, createdByName: 'Admin' });
    }
  }

  function step(n: MockNode, now: number) {
    const p = n.point!;
    if (!p.enabled && p.disabledUntil && Date.parse(p.disabledUntil) <= now) {
      p.enabled = true;
      delete p.disabledUntil;
      addLog(n, { kind: 'enable', user: 'Alarm service', comment: 'Shelving ended' });
    }
    const s = simSample(p.key, now, p.condition.kind === 'bool' ? 'Bool' : 'Int');
    const cur = evaluate(p.condition, s.value, s.quality);
    const rt = { ...n.rt, currentSeverity: cur.severity, currentStatus: cur.status, currentValue: s.value };
    const at = new Date(now).toISOString();
    const L = sevOf(rt.state);
    if (!p.enabled) {
      if (rt.state !== 'OK') Object.assign(rt, { state: 'OK', status: 'Disabled', time: at });
    } else if (SEV.indexOf(cur.severity) > SEV.indexOf(L)) {
      Object.assign(rt, { state: cur.severity, status: cur.status, value: s.value, time: at, ackBy: undefined, ackAt: undefined });
      addLog(n, { kind: 'alarm', state: rt.state, severity: cur.severity, status: cur.status, value: s.value });
    } else if (cur.severity === 'OK' && L !== 'OK' && (acked(rt.state) || !p.latching || L === 'INVALID' || L === 'UNDEFINED')) {
      Object.assign(rt, { state: 'OK', status: 'NO_ALARM', value: s.value, time: at, ackBy: undefined, ackAt: undefined });
      addLog(n, { kind: 'clear', state: 'OK', severity: 'OK', status: cur.status, value: s.value });
    }
    n.rt = rt;
  }

  function tree(machineId: string): AlarmTree {
    if (machineId === 'm1') seed();
    const now = Date.now();
    const mine = nodes.filter((n) => n.machineId === machineId);
    for (const n of mine) if (n.kind === 'point') step(n, now);
    const out: AlarmTreeNode[] = [];
    const walk = (parentId: string | null) => {
      for (const n of mine.filter((x) => x.parentId === parentId).sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name))) {
        const t: AlarmTreeNode = { id: n.id, machineId, parentId: n.parentId, kind: n.kind, name: n.name, path: pathOf(n), sort: n.sort, state: 'OK' };
        if (n.guidance) t.guidance = n.guidance;
        if (n.kind === 'point') {
          t.point = { ...n.point!, label: n.point!.key.replace(/^tag:/, '') };
          t.state = n.point!.enabled ? n.rt.state : 'OK';
          t.live = { ...n.rt };
        } else t.counts = { points: 0, active: 0, acknowledged: 0, disabled: 0 };
        out.push(t);
        walk(n.id);
      }
    };
    walk(null);
    const summary = { points: 0, active: 0, acknowledged: 0, disabled: 0, state: 'OK' as AlarmState };
    for (const p of out.filter((x) => x.kind === 'point')) {
      const bump = (c: { points: number; active: number; acknowledged: number; disabled: number }) => {
        c.points++;
        if (!p.point!.enabled) c.disabled++;
        else if (p.state !== 'OK') c[acked(p.state) ? 'acknowledged' : 'active']++;
      };
      bump(summary);
      summary.state = worst(summary.state, p.state);
      let parent = out.find((x) => x.id === p.parentId);
      while (parent) {
        bump(parent.counts!);
        parent.state = worst(parent.state, p.state);
        parent = out.find((x) => x.id === parent!.parentId);
      }
    }
    return { machineId, nodes: out, connected: true, summary, evaluatedAt: new Date(now).toISOString() };
  }

  const under = (machineId: string, ids: string[]) =>
    nodes.filter((n) => {
      if (n.machineId !== machineId || n.kind !== 'point') return false;
      let cur: MockNode | undefined = n;
      while (cur) {
        if (ids.includes(cur.id)) return true;
        cur = cur.parentId ? nodes.find((x) => x.id === cur!.parentId) : undefined;
      }
      return false;
    });

  const toNode = (machineId: string, id: string) => {
    const n = tree(machineId).nodes.find((x) => x.id === id);
    if (!n) throw d.notFound('Alarm tree node');
    return n;
  };

  const pvStatus = (p: Omit<ArchivePv, 'status'>): ArchivePv['status'] => {
    const s = simSample(p.key, Date.now(), 'Int');
    const ageDays = (Date.now() - Date.parse(p.createdAt)) / 86_400_000;
    const perDay = p.method === 'scan' ? 86_400_000 / p.periodMs : 2_000;
    return {
      state: p.paused ? 'paused' : s.quality === 'Good' ? 'archiving' : 'not-monitored',
      lastValue: s.value,
      lastQuality: s.quality,
      lastStoredAt: new Date().toISOString(),
      firstStoredAt: p.createdAt,
      storedRaw: Math.round(perDay * ageDays),
      stored24h: Math.round(perDay),
      rollupHours: Math.round(ageDays * 24),
    };
  };

  return {
    api: {
      async alarmTree(mid) {
        await d.delay(40);
        d.needUser();
        return tree(mid);
      },
      async createAlarmNode(mid, input) {
        await d.delay();
        d.needAdmin();
        if (!input.name?.trim()) throw new ApiRequestError(400, 'bad-request', 'name is required');
        if (input.kind === 'point' && !input.point?.key) throw new ApiRequestError(400, 'bad-request', 'point.key is required');
        const n: MockNode = {
          id: uid(),
          machineId: mid,
          parentId: input.parentId ?? null,
          kind: input.kind,
          name: input.name.trim(),
          guidance: input.guidance || undefined,
          sort: input.sort ?? nodes.length,
          point: input.point ? { ...input.point, latching: input.point.latching !== false, delaySec: input.point.delaySec ?? 0, enabled: input.point.enabled !== false } : undefined,
          rt: { state: 'OK', currentSeverity: 'OK', status: 'NO_ALARM', currentStatus: 'NO_ALARM' },
        };
        nodes.push(n);
        return toNode(mid, n.id);
      },
      async updateAlarmNode(mid, id, input) {
        await d.delay();
        d.needAdmin();
        const n = nodes.find((x) => x.id === id && x.machineId === mid);
        if (!n) throw d.notFound('Alarm tree node');
        n.name = input.name?.trim() || n.name;
        n.guidance = input.guidance || undefined;
        if (input.parentId !== undefined) n.parentId = input.parentId;
        if (input.point) n.point = { ...input.point };
        addLog(n, { kind: 'config', user: d.needUser().displayName, comment: 'Configuration changed' });
        return toNode(mid, id);
      },
      async deleteAlarmNode(mid, id) {
        await d.delay();
        d.needAdmin();
        const gone = new Set([id]);
        let grew = true;
        while (grew) {
          grew = false;
          for (const n of nodes) if (n.parentId && gone.has(n.parentId) && !gone.has(n.id)) (gone.add(n.id), (grew = true));
        }
        for (let i = nodes.length - 1; i >= 0; i--) if (gone.has(nodes[i]!.id) && nodes[i]!.machineId === mid) nodes.splice(i, 1);
      },
      async importAlarms(mid) {
        await d.delay(300);
        d.needAdmin();
        let area = nodes.find((n) => n.machineId === mid && n.kind === 'area' && !n.parentId && n.name === 'Program alarms');
        if (!area) {
          area = { id: uid(), machineId: mid, parentId: null, kind: 'area', name: 'Program alarms', sort: 99, rt: { state: 'OK', currentSeverity: 'OK', status: 'NO_ALARM', currentStatus: 'NO_ALARM' } };
          nodes.push(area);
        }
        let added = 0;
        let skipped = 0;
        for (const [key, name] of [
          ['tag:Lamp_Fault', '4 Common fault'],
          ['tag:Level_Alarm', '2 Tank level high'],
        ]) {
          if (nodes.some((n) => n.machineId === mid && n.point?.key === key)) {
            skipped++;
            continue;
          }
          nodes.push({ id: uid(), machineId: mid, parentId: area.id, kind: 'point', name: name!, sort: added, point: { key: key!, condition: { kind: 'bool', alarmWhen: true, severity: 'MAJOR' }, latching: true, delaySec: 0, enabled: true }, rt: { state: 'OK', currentSeverity: 'OK', status: 'NO_ALARM', currentStatus: 'NO_ALARM' } });
          added++;
        }
        return { areaId: area.id, added, skipped };
      },
      async ackAlarms(mid, input) {
        await d.delay();
        const u = d.needUser();
        const at = new Date().toISOString();
        for (const n of under(mid, input.nodeIds)) {
          if (n.rt.state === 'OK' || acked(n.rt.state)) continue;
          if (n.rt.currentSeverity === 'OK') n.rt = { ...n.rt, state: 'OK', status: 'NO_ALARM', ackBy: u.displayName, ackAt: at };
          else n.rt = { ...n.rt, state: stateOf(sevOf(n.rt.state), true), ackBy: u.displayName, ackAt: at };
          addLog(n, { kind: 'ack', state: n.rt.state, user: u.displayName, comment: input.comment });
        }
        return tree(mid);
      },
      async unackAlarms(mid, input) {
        await d.delay();
        const u = d.needUser();
        for (const n of under(mid, input.nodeIds)) {
          if (!acked(n.rt.state)) continue;
          n.rt = { ...n.rt, state: stateOf(sevOf(n.rt.state), false), ackBy: undefined, ackAt: undefined };
          addLog(n, { kind: 'unack', state: n.rt.state, user: u.displayName });
        }
        return tree(mid);
      },
      async enableAlarms(mid, input) {
        await d.delay();
        const u = d.needUser();
        if (!input.enabled && !input.until && u.role !== 'admin') throw new ApiRequestError(403, 'forbidden', 'Only an admin can disable alarms without an end time');
        for (const n of under(mid, input.nodeIds)) {
          n.point = { ...n.point!, enabled: input.enabled };
          if (!input.enabled && input.until) n.point.disabledUntil = input.until;
          else delete n.point.disabledUntil;
          addLog(n, { kind: input.enabled ? 'enable' : input.until ? 'shelve' : 'disable', user: u.displayName, comment: input.comment });
        }
        return tree(mid);
      },
      async alarmLog(mid, q = {}) {
        await d.delay(60);
        d.needUser();
        const kinds = q.kind ? q.kind.split(',') : undefined;
        return log.filter((e) => e.machineId === mid && (!kinds || kinds.includes(e.kind)) && (!q.nodeId || e.nodeId === q.nodeId)).slice(0, q.limit ?? 500);
      },
      alarmLogCsvUrl(mid) {
        const rows = ['time,path,key,event,state,status,value,user,comment'];
        for (const e of log.filter((x) => x.machineId === mid)) rows.push([e.at, e.path, e.key ?? '', e.kind, e.state ?? '', e.status ?? '', e.value ?? '', e.user ?? '', e.comment ?? ''].join(','));
        return URL.createObjectURL(new Blob([rows.join('\r\n')], { type: 'text/csv' }));
      },

      async archiveOverview(mid) {
        await d.delay(80);
        d.needUser();
        if (mid === 'm1') seed();
        const list = pvs.filter((p) => p.machineId === mid).map((p) => ({ ...p, status: pvStatus(p) }));
        const storedRaw = list.reduce((n, p) => n + p.status.storedRaw, 0);
        const rollupHours = list.reduce((n, p) => n + p.status.rollupHours, 0);
        return {
          machineId: mid,
          pvs: list,
          totals: {
            pvs: list.length,
            archiving: list.filter((p) => p.status.state === 'archiving').length,
            paused: list.filter((p) => p.paused).length,
            problems: list.filter((p) => !['archiving', 'paused'].includes(p.status.state)).length,
            storedRaw,
            rollupHours,
            approxBytes: storedRaw * 90 + rollupHours * 140,
          },
          budget: { maxItems: 200, alarmPoints: nodes.filter((n) => n.machineId === mid && n.kind === 'point').length, archived: list.filter((p) => !p.paused).length, samplingMs: 1000 },
        };
      },
      async addArchivePvs(mid, input) {
        await d.delay();
        const u = d.needAdmin();
        const map = new Map<string, NodeMapping>((await d.nodeMappings(mid)).map((m) => [m.key, m]));
        const added: ArchivePv[] = [];
        const skipped: { key: string; reason: 'not-mapped' | 'already-archived' | 'not-in-plc' }[] = [];
        for (const key of input.keys) {
          const m = map.get(key);
          if (!m) skipped.push({ key, reason: 'not-mapped' });
          else if (pvs.some((p) => p.machineId === mid && p.key === key)) skipped.push({ key, reason: 'already-archived' });
          else if (m.online === false) skipped.push({ key, reason: 'not-in-plc' });
          else {
            const p = { id: uid(), machineId: mid, key, label: m.label, datatype: m.datatype, method: input.method ?? 'monitor', periodMs: input.periodMs ?? 10_000, deadband: input.deadband ?? 0, rawDays: input.rawDays ?? 365, rollupDays: input.rollupDays ?? 3650, paused: false, createdAt: new Date().toISOString(), createdByName: u.displayName };
            pvs.push(p);
            added.push({ ...p, status: { state: 'never-connected', storedRaw: 0, stored24h: 0, rollupHours: 0 } });
          }
        }
        return { added, skipped };
      },
      async updateArchivePv(mid, id, input) {
        await d.delay();
        d.needAdmin();
        const p = pvs.find((x) => x.id === id && x.machineId === mid);
        if (!p) throw d.notFound('Archived value');
        Object.assign(p, Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)));
        return { ...p, status: pvStatus(p) };
      },
      async setArchivePvPaused(mid, id, paused) {
        await d.delay();
        d.needAdmin();
        const p = pvs.find((x) => x.id === id && x.machineId === mid);
        if (!p) throw d.notFound('Archived value');
        p.paused = paused;
        return { ...p, status: pvStatus(p) };
      },
      async deleteArchivePv(mid, id) {
        await d.delay();
        d.needAdmin();
        const i = pvs.findIndex((x) => x.id === id && x.machineId === mid);
        if (i < 0) throw d.notFound('Archived value');
        pvs.splice(i, 1);
      },
      async archiveData(mid, q) {
        const s = await d.samples(mid, { keys: q.keys, from: q.from, to: q.to, maxPoints: 1000 });
        return s.map((x) => ({ key: x.key, label: pvs.find((p) => p.key === x.key)?.label ?? x.label, process: q.process ?? 'optimized_1000', points: x.points.map((p) => ({ ...p, source: 'raw' as const })) }));
      },
      archiveCsvUrl(mid, q) {
        const rows = ['time,key,label,value,min,max'];
        return URL.createObjectURL(new Blob([[...rows, `# demo: ${q.keys.join(' ')} on ${mid}`].join('\r\n')], { type: 'text/csv' }));
      },
      async alarmNotify(mid) {
        await d.delay();
        d.needUser();
        return {
          channels: { email: false, sms: false },
          recipients: recipients.filter((r) => r.machineId === mid),
          log: sentLog.filter((n) => n.machineId === mid).map(({ machineId: _m, ...n }) => n),
        };
      },
      async addAlarmRecipient(mid, input) {
        await d.delay();
        const u = d.needAdmin();
        const address = input.channel === 'sms' ? input.address.replace(/[\s\-().]/g, '') : input.address.trim();
        if (!input.name?.trim()) throw new ApiRequestError(400, 'bad-request', 'Give a name');
        if (input.channel === 'sms' ? !/^\+[1-9]\d{6,14}$/.test(address) : !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address))
          throw new ApiRequestError(400, 'bad-request', input.channel === 'sms' ? 'Give the phone number in international form, e.g. +46701234567' : 'Not an email address');
        if (recipients.some((r) => r.machineId === mid && r.channel === input.channel && r.address === address)) throw new ApiRequestError(409, 'conflict', 'That address is already a recipient for this machine');
        const r: AlarmRecipient = { id: `rc${recipients.length + 1}`, machineId: mid, name: input.name.trim(), channel: input.channel, address, enabled: input.enabled !== false, createdAt: new Date().toISOString(), createdByName: u.displayName };
        recipients.push(r);
        return r;
      },
      async updateAlarmRecipient(id, patch) {
        await d.delay();
        d.needAdmin();
        const r = recipients.find((x) => x.id === id);
        if (!r) throw d.notFound('Recipient');
        if (patch.name !== undefined) r.name = patch.name.trim();
        if (patch.address !== undefined) r.address = patch.address.trim();
        if (patch.enabled !== undefined) r.enabled = patch.enabled;
        return { ...r };
      },
      async removeAlarmRecipient(id) {
        await d.delay();
        d.needAdmin();
        const i = recipients.findIndex((x) => x.id === id);
        if (i < 0) throw d.notFound('Recipient');
        recipients.splice(i, 1);
      },
      async testAlarmRecipient(id) {
        await d.delay();
        d.needAdmin();
        const r = recipients.find((x) => x.id === id);
        if (!r) throw d.notFound('Recipient');
        const n: AlarmNotification = {
          id: `n${sentLog.length + 1}`,
          recipientId: r.id,
          recipientName: r.name,
          channel: r.channel,
          address: r.address,
          at: new Date().toISOString(),
          status: 'failed',
          alarms: 0,
          text: 'Tagzon test',
          error: r.channel === 'email' ? 'Email is not set up in the demo' : 'SMS is not set up in the demo',
          test: true,
        };
        sentLog.unshift({ ...n, machineId: r.machineId });
        return n;
      },
    },
  };
}
