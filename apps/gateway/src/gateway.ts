/**
 * Gateway main loop: every second POST {apiUrl}/api/gateway/sync (status + buffered rows from fromSeq),
 * apply the returned GatewayInstructions (connect/disconnect, nodes, sampling, pinning) and drop the rows
 * the API acknowledged. Network errors back off; samples keep being buffered on disk meanwhile.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { makeUplink, type Uplink } from './uplink.js';
import { describeProxy, proxyFor } from './proxy.js';
import { dirname, join } from 'node:path';
import type { GatewayInstructions, GatewayStatus, GatewaySync, LiveSample, OnlineProtocol, PlcEvent } from '@tagzon/api-contract';
import type { GatewayConfig } from './config.js';
import type { Link } from './link.js';
import { PlcLink, type NodeView } from './plc.js';
import { PollLink } from './pollLink.js';
import { SampleStore, type Row } from './store.js';
import type { EventFields, ReadResult } from './opcua/readOnlySession.js';
import { executeWrite } from './opcua/writer.js';
import { executeWebApiWrite } from './webapi/webApiWriter.js';
import type { GatewayWrite, WriteResult } from '@tagzon/api-contract';
import { readFileSync } from 'node:fs';

export const GATEWAY_VERSION = '0.4.0';
const MAX_ROWS_PER_SYNC = 5000;

export interface GatewaySnapshot {
  status: GatewayStatus & { droppedRows: number };
  endpointUrl?: string;
  apiUrl: string;
  /** v0.22: the proxy to Tagzon, without its password (undefined: direct). */
  proxy?: string;
  apiError?: string;
  lastSyncAt?: string;
  stoppedLocally: boolean;
  nodes: NodeView[];
  lastSent: Row[];
  bufferBytes: number;
}

export class Gateway {
  readonly store: SampleStore;
  /** The link of the protocol the API asks for (OPC UA until told otherwise). */
  plc: Link;
  private protocol: OnlineProtocol = 'opcua';
  private instructions?: GatewayInstructions;
  private timer?: NodeJS.Timeout;
  private flushTimer?: NodeJS.Timeout;
  private running = false;
  private backoffMs = 0;
  private uplink?: Uplink;
  private apiError?: string;
  private lastSyncAt?: string;
  private lastSent: Row[] = [];
  private stoppedLocally = false;
  // v0.12 writes: results not yet reported, ids already handled (kept on disk so a restart never repeats a write)
  private writeResults: WriteResult[] = [];
  private writing = false;
  private writesDone = new Set<string>();

  constructor(readonly cfg: GatewayConfig, private readonly log: (m: string) => void = (m) => console.log(m)) {
    mkdirSync(cfg.dataDir, { recursive: true });
    this.store = new SampleStore({ dir: cfg.dataDir, maxBytes: cfg.bufferMaxBytes, maxAgeMs: cfg.bufferMaxAgeMs });
    this.plc = this.newLink('opcua');
    try {
      for (const id of JSON.parse(readFileSync(this.doneFile, 'utf8')) as string[]) this.writesDone.add(id);
    } catch {
      // first start: nothing written yet
    }
  }

  private get doneFile() {
    return join(this.cfg.dataDir, 'writes-done.json');
  }

  /** Approved writes run one at a time; each id once, ever. Results go to the API with the next sync. */
  private async runWrites(instr: GatewayInstructions) {
    const todo = (instr.writes ?? []).filter((w) => !this.writesDone.has(w.id));
    if (!todo.length || this.writing) return;
    this.writing = true;
    try {
      for (const w of todo as GatewayWrite[]) {
        this.writesDone.add(w.id);
        writeFileSync(this.doneFile, JSON.stringify([...this.writesDone].slice(-1000)));
        const protocol = instr.protocol ?? 'opcua';
        const wcfg = this.cfg.write ?? { enabled: false, keys: [] };
        const r =
          protocol === 'opcua'
            ? await executeWrite(wcfg, { endpointUrl: instr.endpointUrl, approvedThumbprint: instr.approvedThumbprint, pkiDir: this.cfg.pkiDir ?? join(this.cfg.dataDir, 'pki') }, w, this.isStoppedLocally())
            : protocol === 'webapi'
              ? await executeWebApiWrite(wcfg, { url: instr.endpointUrl, approvedThumbprint: instr.approvedThumbprint }, w, this.isStoppedLocally())
              : { id: w.id, ok: false, error: 'Writing is built for OPC UA and the Web API (S7comm stays read-only)', at: new Date().toISOString() };
        this.log(r.ok ? `write: ${w.key} ${String(r.before)} -> ${String(r.after)} (request ${w.id})` : `write refused: ${w.key}: ${r.error} (request ${w.id})`);
        this.writeResults.push(r);
      }
    } finally {
      this.writing = false;
    }
  }

  private newLink(protocol: OnlineProtocol): Link {
    if (protocol === 'opcua') {
      return new PlcLink({
        pkiDir: this.cfg.pkiDir ?? join(this.cfg.dataDir, 'pki'),
        password: this.cfg.opcuaPassword,
        onSample: (_nodeId, key, r) => this.onSample(key, r),
        onEvent: (e) => this.onEvent(e),
        log: this.log,
      });
    }
    return new PollLink({
      protocol,
      password: this.cfg.plcPassword ?? this.cfg.opcuaPassword,
      onSample: (_nodeId, key, r) => this.onSample(key, r),
      onEvent: (e) => {
        if (!this.stoppedLocally) this.store.add({ t: 'e', ...e, serverTime: new Date().toISOString() });
      },
      log: this.log,
    });
  }

  /** Bring the active link in line with the instructions; a new protocol closes the old link first. */
  private reconcileLink(instr?: GatewayInstructions): Promise<void> {
    const want: OnlineProtocol = instr?.protocol ?? this.protocol;
    if (want !== this.protocol) {
      const old = this.plc;
      this.log(`protocol changed: ${this.protocol} -> ${want}`);
      this.protocol = want;
      this.plc = this.newLink(want);
      this.plc.setStopped(this.stoppedLocally);
      void old.close();
    }
    return this.plc.reconcile(instr);
  }

  start() {
    this.running = true;
    this.flushTimer = setInterval(() => this.store.flush(), 250);
    void this.loop();
  }

  async stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    if (this.flushTimer) clearInterval(this.flushTimer);
    await this.plc.close();
    this.store.flush();
  }

  // ---------------------------------------------------------------- local stop switch

  isStoppedLocally() {
    return existsSync(this.cfg.localStopFile);
  }

  setLocalStop(stop: boolean) {
    if (stop) {
      mkdirSync(dirname(this.cfg.localStopFile), { recursive: true });
      writeFileSync(this.cfg.localStopFile, `stopped locally at ${new Date().toISOString()}\n`);
    } else rmSync(this.cfg.localStopFile, { force: true });
    this.stoppedLocally = stop;
    this.plc.setStopped(stop);
    void this.reconcileLink(this.instructions);
  }

  // ---------------------------------------------------------------- data in

  private onSample(key: string, r: ReadResult) {
    if (this.stoppedLocally) return; // keep nothing new
    this.store.add({
      t: 's',
      key,
      sourceTime: r.sourceTime?.toISOString(),
      serverTime: new Date().toISOString(),
      value: plainValue(r.value),
      quality: r.quality,
    });
  }

  private onEvent(e: EventFields) {
    if (this.stoppedLocally) return;
    const diagnostic = /i=(2130|2131)$/.test(e.eventType ?? '');
    const now = new Date().toISOString();
    const ev: Omit<PlcEvent, 'seq'> = {
      kind: diagnostic ? 'diagnostic' : 'alarm',
      id: e.conditionName || e.sourceName || e.eventId || 'event',
      text: [e.message, diagnostic && e.sourceName && !e.message?.includes(e.sourceName) ? `(${e.sourceName})` : '']
        .filter(Boolean)
        .join(' '),
      severity: e.severity,
      state: e.activeState === true ? 'raised' : e.activeState === false ? (e.ackedState ? 'acked' : 'cleared') : undefined,
      sourceTime: (e.time ?? new Date()).toISOString(),
      serverTime: now,
    };
    this.store.add({ t: 'e', ...ev });
  }

  // ---------------------------------------------------------------- status

  status(): GatewayStatus & { droppedRows: number } {
    const p = this.plc;
    return {
      state: this.stoppedLocally ? 'stopped-locally' : p.state,
      lastSeenAt: new Date().toISOString(),
      gatewayVersion: GATEWAY_VERSION,
      serverCertificate: p.certificate ? { ...p.certificate } : undefined,
      certificateExpiresSoon: p.certificate ? p.certificateExpiresSoon : undefined,
      missingNodes: [...p.missingNodes],
      writableNodes: [...p.writableNodes],
      subscribedItems: p.subscribedItems,
      overload: p.overload || undefined,
      backlog: this.store.backlog(),
      error: p.error,
      warnings: p.warnings?.length ? [...p.warnings] : undefined,
      // not in the frozen contract type; extra field the API may ignore
      droppedRows: this.store.droppedRows,
    };
  }

  snapshot(): GatewaySnapshot {
    return {
      status: this.status(),
      endpointUrl: this.instructions?.endpointUrl,
      apiUrl: this.cfg.apiUrl,
      proxy: this.cfg.proxy && proxyFor(new URL(this.cfg.apiUrl), this.cfg.proxy) ? describeProxy(this.cfg.proxy) : undefined,
      apiError: this.apiError,
      lastSyncAt: this.lastSyncAt,
      stoppedLocally: this.stoppedLocally,
      nodes: [...this.plc.nodes.values()],
      lastSent: this.lastSent,
      bufferBytes: this.store.bytes(),
    };
  }

  // ---------------------------------------------------------------- sync loop

  private async loop() {
    if (!this.running) return;
    const interval = this.cfg.syncIntervalMs ?? 1000;
    try {
      await this.tick();
      this.backoffMs = 0;
    } catch (err) {
      const msg = (err as Error).message;
      // print each new API problem once (also shown on the status page), so a wrong URL or token is visible here
      if (msg !== this.apiError) this.log(`API problem: ${msg}`);
      this.apiError = msg;
      this.backoffMs = Math.min(this.cfg.maxBackoffMs ?? 30_000, this.backoffMs ? this.backoffMs * 2 : interval);
    }
    if (this.running) this.timer = setTimeout(() => void this.loop(), this.backoffMs || interval);
  }

  /** One sync round (exported for tests). */
  async tick() {
    const stopped = this.isStoppedLocally();
    if (stopped !== this.stoppedLocally) this.log(stopped ? 'local stop switch ON: disconnecting from the PLC' : 'local stop switch OFF');
    this.stoppedLocally = stopped;
    this.plc.setStopped(stopped);
    // keep the PLC link alive even while the API is unreachable (store-and-forward)
    void this.reconcileLink(this.instructions);

    const rows = stopped ? [] : this.store.unacked(MAX_ROWS_PER_SYNC);
    const samples: LiveSample[] = [];
    const events: PlcEvent[] = [];
    for (const r of rows) {
      const { t, ...rest } = r;
      if (t === 's') samples.push(rest as LiveSample);
      else events.push(rest as PlcEvent);
    }
    const body: GatewaySync = {
      gatewayId: this.cfg.gatewayId,
      gatewayVersion: GATEWAY_VERSION,
      status: this.status(),
      fromSeq: rows[0]?.seq ?? this.store.ackedSeq + 1,
      samples,
      events,
      ...(this.writeResults.length ? { writeResults: [...this.writeResults] } : {}),
    };
    const reported = this.writeResults.length;
    this.uplink ??= makeUplink(this.cfg);
    const res = await this.uplink(`${this.cfg.apiUrl}/api/gateway/sync`, JSON.stringify(body), { 'content-type': 'application/json', authorization: `Bearer ${this.cfg.gatewayToken}` }, 15_000);
    if (!res.ok) {
      throw new Error(
        `API answered ${res.status}${res.status === 401 ? ' (gateway token rejected: the connection was removed or paired again; run a new start file from LogiPulse, Online -> Start gateway)' : ''}`,
      );
    }
    const instr = (await res.json()) as GatewayInstructions;
    if (this.apiError || !this.lastSyncAt) this.log('API connected');
    this.apiError = undefined;
    this.lastSyncAt = new Date().toISOString();
    if (rows.length) this.lastSent = [...this.lastSent, ...rows].slice(-20);
    if (typeof instr.ackSeq === 'number') this.store.ack(instr.ackSeq);
    this.instructions = instr;
    this.writeResults.splice(0, reported); // delivered with this sync
    void this.runWrites(instr);
    // do not block the sync loop on a slow PLC connect; the next sync reports the outcome
    void this.reconcileLink(instr);
  }
}

function plainValue(v: unknown): boolean | number | string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'boolean' || typeof v === 'number' || typeof v === 'string') return v;
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'number')) {
    // node-opcua Int64/UInt64 as [high, low]
    return (BigInt(v[0]) * 4294967296n + BigInt(v[1] >>> 0)).toString();
  }
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}
