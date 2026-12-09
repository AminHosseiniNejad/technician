/**
 * Gateway main loop: every second POST {apiUrl}/api/gateway/sync (status + buffered rows from fromSeq),
 * apply the returned GatewayInstructions (connect/disconnect, nodes, sampling, pinning) and drop the rows
 * the API acknowledged. Network errors back off; samples keep being buffered on disk meanwhile.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { GatewayInstructions, GatewayStatus, GatewaySync, LiveSample, PlcEvent } from '@technician/api-contract';
import type { GatewayConfig } from './config.js';
import { PlcLink, type NodeView } from './plc.js';
import { SampleStore, type Row } from './store.js';
import type { EventFields, ReadResult } from './opcua/readOnlySession.js';

export const GATEWAY_VERSION = '0.3.0';
const MAX_ROWS_PER_SYNC = 5000;

export interface GatewaySnapshot {
  status: GatewayStatus & { droppedRows: number };
  endpointUrl?: string;
  apiUrl: string;
  apiError?: string;
  lastSyncAt?: string;
  stoppedLocally: boolean;
  nodes: NodeView[];
  lastSent: Row[];
  bufferBytes: number;
}

export class Gateway {
  readonly store: SampleStore;
  readonly plc: PlcLink;
  private instructions?: GatewayInstructions;
  private timer?: NodeJS.Timeout;
  private flushTimer?: NodeJS.Timeout;
  private running = false;
  private backoffMs = 0;
  private apiError?: string;
  private lastSyncAt?: string;
  private lastSent: Row[] = [];
  private stoppedLocally = false;

  constructor(readonly cfg: GatewayConfig, private readonly log: (m: string) => void = (m) => console.log(m)) {
    mkdirSync(cfg.dataDir, { recursive: true });
    this.store = new SampleStore({ dir: cfg.dataDir, maxBytes: cfg.bufferMaxBytes, maxAgeMs: cfg.bufferMaxAgeMs });
    this.plc = new PlcLink({
      pkiDir: cfg.pkiDir ?? join(cfg.dataDir, 'pki'),
      password: cfg.opcuaPassword,
      onSample: (nodeId, key, r) => this.onSample(key, r),
      onEvent: (e) => this.onEvent(e),
      log,
    });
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
    void this.plc.reconcile(this.instructions);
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
      // not in the frozen contract type; extra field the API may ignore
      droppedRows: this.store.droppedRows,
    };
  }

  snapshot(): GatewaySnapshot {
    return {
      status: this.status(),
      endpointUrl: this.instructions?.endpointUrl,
      apiUrl: this.cfg.apiUrl,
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
      this.apiError = (err as Error).message;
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
    void this.plc.reconcile(this.instructions);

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
    };
    const res = await fetch(`${this.cfg.apiUrl}/api/gateway/sync`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.cfg.gatewayToken}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`API answered ${res.status}${res.status === 401 ? ' (gateway token rejected)' : ''}`);
    const instr = (await res.json()) as GatewayInstructions;
    this.apiError = undefined;
    this.lastSyncAt = new Date().toISOString();
    if (rows.length) this.lastSent = [...this.lastSent, ...rows].slice(-20);
    if (typeof instr.ackSeq === 'number') this.store.ack(instr.ackSeq);
    this.instructions = instr;
    // do not block the sync loop on a slow PLC connect; the next sync reports the outcome
    void this.plc.reconcile(instr);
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
