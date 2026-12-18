/**
 * Mock of the R3 routes (read-only online add-on). Values come from ./plcSim through a timer-driven
 * stand-in for EventSource. Machine m1 has an online connection whose server certificate still
 * waits for admin approval (approve it on the Online tab to see live values). Nothing here, like
 * the real API, has a way to change a PLC value.
 */
import { cone } from '@technician/analysis';
import type {
  DeviceNode,
  GatewayStatus,
  LiveValue,
  Machine,
  NodeMapping,
  OnlineConfig,
  OnlineConfigInput,
  PlcEvent,
  ProgramModel,
  SampleSeries,
  TrendDef,
  User,
  WatchTable,
} from '@technician/api-contract';
import { ApiRequestError, type Api, type LiveSource, type SampleQuery } from '../client';
import { parseWatchTableXml, previewKeys } from '../../online/watchXml';
import { activeDiagnostics, isSimulated, MISSING_KEYS, simEvents, simSample, STALE_KEYS, WRITABLE_KEYS } from './plcSim';

type R3Api = Pick<
  Api,
  | 'getOnlineConfig'
  | 'putOnlineConfig'
  | 'rotateGatewayToken'
  | 'createGatewayPairing'
  | 'deleteOnlineConfig'
  | 'approveCertificate'
  | 'nodeMappings'
  | 'openLive'
  | 'liveSnapshot'
  | 'listWatchTables'
  | 'createWatchTable'
  | 'updateWatchTable'
  | 'deleteWatchTable'
  | 'watchTableFromXref'
  | 'importWatchTable'
  | 'listTrends'
  | 'createTrend'
  | 'deleteTrend'
  | 'samples'
  | 'samplesCsvUrl'
  | 'plcEvents'
  | 'alarmCapture'
  | 'deviceTree'
>;

export interface R3Deps {
  machines: Machine[];
  needUser: () => User;
  needAdmin: () => User;
  delay: (ms?: number) => Promise<unknown>;
  notFound: (what: string) => ApiRequestError;
  latestVersionId: (machineId: string) => string | undefined;
  model: (versionId: string) => ProgramModel | undefined;
}

interface Stored {
  config: Omit<OnlineConfig, 'status' | 'gatewayToken'>;
  cert: NonNullable<GatewayStatus['serverCertificate']>;
  createdAt: number;
}

const DAY = 24 * 60 * 60_000;
const randHex = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('');
const token = () => `gwt_${randHex(40)}`;
const thumb = (seed: string) => {
  let h = 2166136261;
  let out = '';
  for (let i = 0; i < 20; i++) {
    for (const c of seed) h = Math.imul(h ^ (c.charCodeAt(0) + i), 16777619) >>> 0;
    out += (h & 0xff).toString(16).padStart(2, '0').toUpperCase();
  }
  return out.match(/../g)!.join(':');
};

/** Live subscriptions currently open (for subscribedItems in the status). */
const openKeys = new Map<number, string[]>();
let nextStream = 1;

export function createR3(d: R3Deps): { api: R3Api } {
  const store = new Map<string, Stored>();
  const watch: WatchTable[] = [];
  const trends: TrendDef[] = [];
  let seq = 1;

  // ------------------------------------------------------------ seed: m1 with an unapproved certificate
  store.set('m1', {
    config: {
      machineId: 'm1',
      enabled: true,
      protocol: 'opcua',
      endpointUrl: 'opc.tcp://192.168.0.1:4840',
      username: 'technician-read',
      samplingMs: 1000,
      maxItems: 200,
      retentionDays: 7,
      securityMode: 'SignAndEncrypt',
      gatewayId: 'gw-tb01',
    },
    cert: { thumbprint: thumb('PLC_1'), subject: 'CN=PLC_1, O=Fabrik A, OU=Linje 2', notAfter: new Date(Date.now() + 45 * DAY).toISOString(), approved: false },
    createdAt: Date.now() - 8 * DAY,
  });

  const modelOf = (machineId: string) => {
    const vid = d.latestVersionId(machineId);
    return vid ? d.model(vid) : undefined;
  };

  function nodes(machineId: string): NodeMapping[] {
    const m = modelOf(machineId);
    if (!m) return [];
    const out: NodeMapping[] = [];
    for (const t of m.tags) {
      const key = `tag:${t.name}`;
      out.push({ key, label: t.address ? `${t.name} (${t.address})` : t.name, nodeId: `ns=3;s="${t.name}"`, datatype: t.datatype, online: !MISSING_KEYS.includes(key) });
    }
    for (const b of m.blocks) {
      if (b.kind !== 'DB') continue;
      for (const sec of b.interface) {
        for (const mem of sec.members) {
          const key = `db:${b.name}.${mem.name}`;
          out.push({ key, label: `"${b.name}".${mem.name}`, nodeId: `ns=3;s="${b.name}".${mem.name}`, datatype: mem.datatype, online: !MISSING_KEYS.includes(key) });
        }
      }
    }
    for (const k of MISSING_KEYS) {
      if (!out.some((n) => n.key === k)) {
        const [db, mem] = k.slice(3).split('.');
        out.push({ key: k, label: `"${db}".${mem}`, nodeId: `ns=3;s="${db}".${mem}`, datatype: 'Word', online: false });
      }
    }
    return out;
  }

  const datatypeOf = (machineId: string) => {
    const map = new Map(nodes(machineId).map((n) => [n.key, n.datatype]));
    return (key: string) => map.get(key);
  };
  const labelOf = (machineId: string) => {
    const map = new Map(nodes(machineId).map((n) => [n.key, n.label]));
    return (key: string) => map.get(key) ?? key.replace(/^(tag|db|addr):/, '');
  };

  function status(machineId: string): GatewayStatus {
    const s = store.get(machineId);
    if (!s) return { state: 'disabled', missingNodes: [], writableNodes: [], subscribedItems: 0, backlog: 0 };
    const now = Date.now();
    const notAfter = Date.parse(s.cert.notAfter);
    const base: GatewayStatus = {
      state: 'connected',
      lastSeenAt: new Date(now - 900).toISOString(),
      gatewayVersion: '0.5.0',
      serverCertificate: { ...s.cert },
      certificateExpiresSoon: notAfter - now < 60 * DAY,
      missingNodes: MISSING_KEYS.map((k) => nodes(machineId).find((n) => n.key === k)?.nodeId ?? k),
      writableNodes: WRITABLE_KEYS.map((k) => nodes(machineId).find((n) => n.key === k)?.nodeId ?? k),
      subscribedItems: new Set([...openKeys.values()].flat().concat(trends.filter((t) => t.machineId === machineId).map((t) => t.key))).size,
      overload: false,
      backlog: Math.floor(now / 1000) % 7 === 0 ? 120 : 0,
    };
    if (s.config.protocol === 's7') {
      // S7comm: no certificate, no events; the gateway always reports the protocol warning
      base.serverCertificate = undefined;
      base.certificateExpiresSoon = undefined;
      base.writableNodes = [];
      base.warnings = ['S7comm is unencrypted and has no login. "Permit access with PUT/GET" also lets other S7 clients write; Technician only sends read requests.'];
    }
    if (!s.config.enabled) return { ...base, state: 'disabled', subscribedItems: 0, backlog: 0 };
    if (s.config.protocol !== 's7' && !s.cert.approved) return { ...base, state: 'connecting', subscribedItems: 0, error: 'Server certificate is waiting for approval in Technician (pinning).' };
    return base;
  }

  const out = (machineId: string, withToken?: string): OnlineConfig => {
    const s = store.get(machineId)!;
    return { ...structuredClone(s.config), status: status(machineId), ...(withToken ? { gatewayToken: withToken } : {}) };
  };

  const live = (machineId: string, key: string, now: number, sampling: number, dt: (k: string) => string | undefined): LiveValue => {
    const sampleT = Math.floor(now / sampling) * sampling;
    const stale = STALE_KEYS[key];
    const t = stale ? now - stale : sampleT;
    const s = simSample(key, t, dt(key));
    void machineId;
    return { key, value: s.value, quality: s.quality, sourceTime: new Date(t).toISOString(), ageMs: stale ?? now - sampleT };
  };

  const connected = (machineId: string) => status(machineId).state === 'connected';
  const sampling = (machineId: string) => store.get(machineId)?.config.samplingMs ?? 1000;

  class FakeLiveSource implements LiveSource {
    private listeners = new Map<string, Set<(e: MessageEvent<string>) => void>>();
    private timers: ReturnType<typeof setInterval>[] = [];
    private last = new Map<string, string>();
    private id = nextStream++;
    constructor(
      machineId: string,
      private keys: string[],
    ) {
      openKeys.set(this.id, keys);
      const dt = datatypeOf(machineId);
      const tick = (all: boolean) => {
        if (!connected(machineId)) return;
        const now = Date.now();
        const changed: LiveValue[] = [];
        for (const k of this.keys) {
          const v = live(machineId, k, now, sampling(machineId), dt);
          const sig = `${JSON.stringify(v.value)}|${v.quality}`;
          if (all || this.last.get(k) !== sig) changed.push(v);
          this.last.set(k, sig);
        }
        if (changed.length) this.emit('values', JSON.stringify(changed));
      };
      this.timers.push(
        setTimeout(() => {
          // Like the API: 404 (EventSource error) when the machine has no online connection.
          if (!store.has(machineId)) return this.emit('error', '');
          this.emit('open', '');
          this.emit('status', JSON.stringify(status(machineId)));
          // Keys without a value yet first come back as waiting for initial data.
          if (connected(machineId))
            this.emit('values', JSON.stringify(this.keys.map((key): LiveValue => ({ key, value: null, quality: 'Bad_WaitingForInitialData', ageMs: 0 }))));
        }, 60) as unknown as ReturnType<typeof setInterval>,
      );
      this.timers.push(setTimeout(() => tick(true), 450) as unknown as ReturnType<typeof setInterval>);
      this.timers.push(setInterval(() => tick(false), 250));
      this.timers.push(setInterval(() => this.emit('status', JSON.stringify(status(machineId))), 5000));
    }
    addEventListener(type: string, fn: (e: MessageEvent<string>) => void) {
      let set = this.listeners.get(type);
      if (!set) this.listeners.set(type, (set = new Set()));
      set.add(fn);
    }
    removeEventListener(type: string, fn: (e: MessageEvent<string>) => void) {
      this.listeners.get(type)?.delete(fn);
    }
    close() {
      this.timers.forEach((t) => clearInterval(t));
      this.timers = [];
      this.listeners.clear();
      openKeys.delete(this.id);
    }
    private emit(type: string, data: string) {
      const ev = new MessageEvent<string>(type, { data });
      for (const fn of [...(this.listeners.get(type) ?? [])]) fn(ev);
    }
  }

  // ------------------------------------------------------------ seed: watch table and trends
  watch.push({
    id: 'wt1',
    machineId: 'm1',
    name: 'Transportband – start',
    keys: [
      { key: 'tag:Start_PB', label: 'Start_PB (%I0.0)', format: 'bool' },
      { key: 'tag:Stop_PB', label: 'Stop_PB (%I0.1)', format: 'bool' },
      { key: 'tag:EStop_OK', label: 'EStop_OK (%I0.2)', format: 'bool' },
      { key: 'tag:System_Running', label: 'System_Running (%M10.0)', format: 'bool' },
      { key: 'tag:Start_Delay_Done', label: 'Start_Delay_Done (%M10.3)', format: 'bool' },
      { key: 'tag:Motor1_Run', label: 'Motor1_Run (%Q4.0)', format: 'bool' },
      { key: 'tag:Motor1_Feedback', label: 'Motor1_Feedback (%I0.3)', format: 'bool' },
      { key: 'tag:Speed_Actual', label: 'Speed_Actual (%IW64)', format: 'dec' },
      { key: 'tag:Speed_Percent', label: 'Speed_Percent (%MD40)', format: 'real' },
      { key: 'tag:Status_Word', label: 'Status_Word (%MW10)', format: 'hex' },
      { key: 'tag:Pointer_Index', label: 'Pointer_Index (%MW20)', format: 'dec' },
      { key: 'db:Drive_DB.Error', label: '"Drive_DB".Error', format: 'hex' },
    ],
    createdByName: 'Admin (demo)',
    updatedAt: new Date(Date.now() - 2 * DAY).toISOString(),
  });
  for (const [key, label] of [
    ['tag:Speed_Actual', 'Speed_Actual (%IW64)'],
    ['tag:Motor1_Run', 'Motor1_Run (%Q4.0)'],
    ['tag:EStop_OK', 'EStop_OK (%I0.2)'],
  ] as const) {
    trends.push({ id: `tr${trends.length + 1}`, machineId: 'm1', key, label, samplingMs: 1000, createdByName: 'Admin (demo)', createdAt: new Date(Date.now() - 7 * DAY).toISOString() });
  }

  function series(machineId: string, q: SampleQuery): SampleSeries[] {
    const from = Date.parse(q.from);
    const to = Math.min(Date.parse(q.to), Date.now());
    const s = store.get(machineId);
    const start = Math.max(from, (s?.createdAt ?? Date.now()) - 0, Date.now() - (s?.config.retentionDays ?? 7) * DAY);
    const maxPoints = Math.min(Math.max(q.maxPoints ?? 2000, 10), 5000);
    const samp = sampling(machineId);
    const dt = datatypeOf(machineId);
    const lab = labelOf(machineId);
    return q.keys.map((key) => {
      const points: SampleSeries['points'] = [];
      if (!(to > start) || !isSimulated(key)) return { key, label: lab(key), points };
      const span = to - start;
      const step = Math.max(samp, Math.ceil(span / 200_000));
      const bucket = Math.max(step, span / maxPoints);
      let t = Math.ceil(start / step) * step;
      while (t <= to) {
        const end = Math.min(to + 1, t + bucket);
        let mn = Infinity;
        let mx = -Infinity;
        let last: number | boolean | null = null;
        let tl = t;
        for (; t < end; t += step) {
          const v = simSample(key, t, dt(key)).value;
          if (typeof v === 'number' || typeof v === 'boolean') {
            const n = typeof v === 'boolean' ? (v ? 1 : 0) : v;
            mn = Math.min(mn, n);
            mx = Math.max(mx, n);
            last = v;
            tl = t;
          }
        }
        if (last !== null) points.push({ t: new Date(tl).toISOString(), v: last, ...(mn < mx ? { min: mn, max: mx } : {}) });
      }
      return { key, label: lab(key), points };
    });
  }

  const needConfig = (machineId: string) => {
    const s = store.get(machineId);
    if (!s) throw d.notFound('online connection');
    return s;
  };
  const validate = (input: OnlineConfigInput) => {
    const url = input.endpointUrl?.trim() ?? '';
    const protocol = input.protocol ?? 'opcua';
    const ok = protocol === 'webapi' ? /^https:\/\/[^\s/?#]+(:\d+)?\/?$/.test(url) : protocol === 's7' ? /^s7:\/\/[^\s/?#:]+(:\d+)?\/?(\?\S*)?$/.test(url) : /^opc\.tcp:\/\/[^\s/]+(:\d+)?(\/\S*)?$/.test(url);
    if (!ok) throw new ApiRequestError(400, 'bad-request', `endpointUrl does not fit protocol ${protocol}`);
    if (input.samplingMs !== undefined && input.samplingMs < 100) throw new ApiRequestError(400, 'bad-request', 'samplingMs must be at least 100');
    if (input.retentionDays !== undefined && (input.retentionDays < 7 || input.retentionDays > 30)) throw new ApiRequestError(400, 'bad-request', 'retentionDays must be 7..30');
    if (input.maxItems !== undefined && (input.maxItems < 1 || input.maxItems > 10_000)) throw new ApiRequestError(400, 'bad-request', 'maxItems out of range');
  };

  const api: R3Api = {
    async getOnlineConfig(mid) {
      await d.delay(60);
      d.needUser();
      if (!d.machines.some((m) => m.id === mid)) throw d.notFound('machine');
      return store.has(mid) ? out(mid) : null;
    },
    async putOnlineConfig(mid, input) {
      await d.delay();
      d.needAdmin();
      if (!d.machines.some((m) => m.id === mid)) throw d.notFound('machine');
      validate(input);
      const existing = store.get(mid);
      const protocol = input.protocol ?? existing?.config.protocol ?? 'opcua';
      if (protocol === 's7' && existing?.config.protocol !== 's7' && input.acknowledgeUnencrypted !== true) {
        throw new ApiRequestError(400, 'bad-request', 'S7comm (PUT/GET) is unencrypted and has no login: confirm with acknowledgeUnencrypted: true');
      }
      const config = {
        machineId: mid,
        enabled: !!input.enabled,
        protocol,
        endpointUrl: input.endpointUrl.trim(),
        username: protocol === 's7' ? undefined : input.username?.trim() || undefined,
        samplingMs: input.samplingMs ?? 1000,
        maxItems: input.maxItems ?? 200,
        retentionDays: input.retentionDays ?? 7,
        securityMode: protocol === 'opcua' ? ('SignAndEncrypt' as const) : protocol === 'webapi' ? ('TLS' as const) : ('None' as const),
        gatewayId: existing?.config.gatewayId ?? `gw-${mid}-${randHex(4)}`,
        ...(input.versionId ? { versionId: input.versionId } : {}),
      };
      if (existing) {
        existing.config = config;
        return out(mid);
      }
      const host = /^[a-z.0-9]+:\/\/([^:/?]+)/.exec(config.endpointUrl)?.[1] ?? 'plc';
      store.set(mid, {
        config,
        cert: { thumbprint: thumb(host + mid), subject: `CN=${host}`, notAfter: new Date(Date.now() + 400 * DAY).toISOString(), approved: false },
        createdAt: Date.now(),
      });
      return out(mid, token());
    },
    async rotateGatewayToken(mid) {
      await d.delay();
      d.needAdmin();
      needConfig(mid);
      return { gatewayToken: token() };
    },
    async createGatewayPairing(mid) {
      await d.delay();
      d.needAdmin();
      needConfig(mid);
      return { code: `tpc_${'demo'.padEnd(27, '0')}`, expiresAt: new Date(Date.now() + 15 * 60_000).toISOString() };
    },
    async deleteOnlineConfig(mid) {
      await d.delay();
      d.needAdmin();
      needConfig(mid);
      store.delete(mid);
    },
    async approveCertificate(mid, thumbprint) {
      await d.delay();
      d.needAdmin();
      const s = needConfig(mid);
      if (thumbprint === null) {
        s.cert.approved = false;
        return out(mid);
      }
      if (s.cert.thumbprint !== thumbprint) throw new ApiRequestError(409, 'conflict', 'The gateway reports a different certificate now; reload and check again.');
      s.cert.approved = true;
      return out(mid);
    },
    async nodeMappings(mid) {
      await d.delay();
      d.needUser();
      needConfig(mid);
      return nodes(mid);
    },
    openLive(mid, keys) {
      d.needUser();
      return new FakeLiveSource(mid, [...new Set(keys)]);
    },
    async liveSnapshot(mid, keys) {
      await d.delay(60);
      d.needUser();
      needConfig(mid);
      const dt = datatypeOf(mid);
      const now = Date.now();
      return keys.map((k) => live(mid, k, now, sampling(mid), dt));
    },

    async listWatchTables(mid) {
      await d.delay();
      d.needUser();
      return structuredClone(watch.filter((w) => w.machineId === mid)).sort((a, b) => a.name.localeCompare(b.name));
    },
    async createWatchTable(mid, input) {
      await d.delay();
      const u = d.needUser();
      if (!input.name?.trim()) throw new ApiRequestError(400, 'bad-request', 'name is required');
      const w: WatchTable = { id: `wt${Date.now().toString(36)}${randHex(3)}`, machineId: mid, name: input.name.trim(), keys: input.keys, createdByName: u.displayName, updatedAt: new Date().toISOString() };
      watch.push(w);
      return structuredClone(w);
    },
    async updateWatchTable(id, input) {
      await d.delay();
      d.needUser();
      const w = watch.find((x) => x.id === id);
      if (!w) throw d.notFound('watch table');
      if (!input.name?.trim()) throw new ApiRequestError(400, 'bad-request', 'name is required');
      w.name = input.name.trim();
      w.keys = input.keys;
      w.updatedAt = new Date().toISOString();
      return structuredClone(w);
    },
    async deleteWatchTable(id) {
      await d.delay();
      d.needUser();
      const i = watch.findIndex((x) => x.id === id);
      if (i < 0) throw d.notFound('watch table');
      watch.splice(i, 1);
    },
    async watchTableFromXref(mid, name, key) {
      await d.delay();
      d.needUser();
      const m = modelOf(mid);
      const lab = labelOf(mid);
      const keys = [key];
      if (m) {
        const c = cone(m, key, 4);
        for (const l of c.leaves) if (!keys.includes(l.key)) keys.push(l.key);
        const walk = (n: typeof c.root) => {
          for (const ch of n.children) {
            if (!keys.includes(ch.key)) keys.push(ch.key);
            walk(ch);
          }
        };
        walk(c.root);
      }
      const live = keys.filter((k) => /^(tag|db|addr):/.test(k)).slice(0, 30);
      return api.createWatchTable(mid, { name, keys: live.map((k) => ({ key: k, label: lab(k), format: 'auto' as const })) });
    },
    async importWatchTable(mid, file, onProgress) {
      onProgress?.(0.3);
      const text = await file.text();
      const p = parseWatchTableXml(text);
      if (p.error) throw new ApiRequestError(400, 'bad-request', p.error === 'empty' ? 'The watch table has no entries' : 'Not a TIA watch table export (SimaticML)');
      onProgress?.(1);
      const lab = labelOf(mid);
      const keys = previewKeys(p).map((k) => ({ ...k, label: k.key.startsWith('tag:') ? lab(k.key) : k.label }));
      return api.createWatchTable(mid, { name: p.name || file.name.replace(/\.xml$/i, ''), keys });
    },

    async listTrends(mid) {
      await d.delay();
      d.needUser();
      return structuredClone(trends.filter((t) => t.machineId === mid));
    },
    async createTrend(mid, input) {
      await d.delay();
      const u = d.needUser();
      needConfig(mid);
      const n = nodes(mid).find((x) => x.key === input.key);
      if (!n) throw new ApiRequestError(400, 'not-mapped', 'The key has no OPC UA node in the program export.');
      if (n.online === false) throw new ApiRequestError(409, 'not-online', 'The node does not exist online (export vs online check).');
      const existing = trends.find((t) => t.machineId === mid && t.key === input.key);
      if (existing) return structuredClone(existing);
      const t: TrendDef = {
        id: `tr${Date.now().toString(36)}${randHex(3)}`,
        machineId: mid,
        key: input.key,
        label: n.label,
        samplingMs: input.samplingMs ?? sampling(mid),
        deadband: input.deadband,
        createdByName: u.displayName,
        createdAt: new Date().toISOString(),
      };
      trends.push(t);
      return structuredClone(t);
    },
    async deleteTrend(id) {
      await d.delay();
      d.needUser();
      const i = trends.findIndex((x) => x.id === id);
      if (i < 0) throw d.notFound('trend');
      trends.splice(i, 1);
    },
    async samples(mid, q) {
      await d.delay(150);
      d.needUser();
      return series(mid, q);
    },
    samplesCsvUrl(mid, q) {
      const rows = ['key;time;value;min;max'];
      for (const s of series(mid, { ...q, maxPoints: 5000 })) {
        for (const p of s.points) rows.push([s.key, p.t, p.v === null ? '' : String(p.v), p.min ?? '', p.max ?? ''].join(';'));
      }
      return URL.createObjectURL(new Blob(['﻿' + rows.join('\r\n')], { type: 'text/csv' }));
    },

    async plcEvents(mid, q = {}) {
      await d.delay();
      d.needUser();
      if (!store.get(mid)?.cert.approved) return [];
      const to = q.to ? Date.parse(q.to) : Date.now();
      const from = q.from ? Date.parse(q.from) : to - DAY;
      return simEvents(from, Math.min(to, Date.now()))
        .filter((e) => !q.kind || e.kind === q.kind)
        .slice(0, Math.min(q.limit ?? 500, 500))
        .map((e) => ({ ...e, seq: seq++ }) as PlcEvent);
    },
    async alarmCapture(_mid, seq) {
      await d.delay();
      d.needUser();
      const now = Date.now();
      const event: PlcEvent = { seq, kind: 'alarm', id: 'demo', text: 'Demo alarm', state: 'raised', sourceTime: new Date(now).toISOString(), serverTime: new Date(now).toISOString() };
      return { event, from: new Date(now - 30_000).toISOString(), to: new Date(now + 10_000).toISOString(), samplingMs: 1000, series: [], notes: ['The demo has no stored samples; connect a gateway to see captures.'] };
    },
    async deviceTree(mid) {
      await d.delay();
      d.needUser();
      const m = modelOf(mid);
      if (!m) return [];
      const ok = connected(mid);
      const active = activeDiagnostics(Date.now());
      return m.hardware.map(
        (h): DeviceNode => {
          const faults = ok ? (active.get(h.id) ?? []).map((e) => ({ ...e, seq: seq++ }) as PlcEvent) : [];
          return { hardwareId: h.id, name: h.name, type: h.type, parentId: h.parentId, faults, state: !ok ? 'unknown' : faults.length ? 'fault' : 'ok' };
        },
      );
    },
  };
  return { api };
}
