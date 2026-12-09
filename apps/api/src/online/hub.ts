import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { LiveSample } from '@technician/api-contract';

/**
 * In-process state of the online add-on (one API process):
 *  - interest: keys of open live views per machine, with expiry (an SSE stream refreshes it while open)
 *  - latest value per machine and key, fed by POST /api/gateway/sync
 *  - an event bus: 'samples:<machineId>' with the keys that got a new value
 *  - per machine: when the gateway last synced, which nodes it was told to monitor and which of them were
 *    found online (export-vs-online check)
 * Nothing here is persisted; after a restart the gateway's next sync refills it.
 */
export interface Latest {
  value: LiveSample['value'];
  quality: string;
  sourceTime?: string;
  serverTime: string;
  seq: number;
}

interface Interest {
  machineId: string;
  keys: string[];
  expiresAt: number;
  since: number;
}

interface SyncState {
  lastSyncAt: number;
  connected: boolean;
  /** Node ids sent in the previous instructions (the gateway monitors these). */
  sentNodes: Set<string>;
  /** Node id -> found online, from the gateway's checks. */
  checked: Map<string, boolean>;
}

export const INTEREST_TTL_MS = 30_000;

export class OnlineHub {
  readonly bus = new EventEmitter();
  private readonly interest = new Map<string, Interest>();
  private readonly latest = new Map<string, Map<string, Latest>>();
  private readonly sync = new Map<string, SyncState>();

  constructor() {
    this.bus.setMaxListeners(0);
  }

  // ---------------------------------------------------------------- interest

  register(machineId: string, keys: string[], ttlMs = INTEREST_TTL_MS): string {
    const id = randomUUID();
    this.interest.set(id, { machineId, keys, expiresAt: Date.now() + ttlMs, since: Date.now() });
    return id;
  }

  refresh(id: string, ttlMs = INTEREST_TTL_MS): void {
    const i = this.interest.get(id);
    if (i) i.expiresAt = Date.now() + ttlMs;
  }

  release(id: string): void {
    this.interest.delete(id);
  }

  /** Keys of open views, oldest view first, without duplicates. */
  viewKeys(machineId: string): string[] {
    const now = Date.now();
    const out = new Set<string>();
    const list = [...this.interest.entries()].filter(([id, i]) => {
      if (i.expiresAt < now) {
        this.interest.delete(id);
        return false;
      }
      return i.machineId === machineId;
    });
    list.sort((a, b) => a[1].since - b[1].since);
    for (const [, i] of list) for (const k of i.keys) out.add(k);
    return [...out];
  }

  forgetMachine(machineId: string): void {
    for (const [id, i] of this.interest) if (i.machineId === machineId) this.interest.delete(id);
    this.latest.delete(machineId);
    this.sync.delete(machineId);
  }

  // ---------------------------------------------------------------- values

  /** Keep the newest value per key and tell listeners which keys changed. */
  publish(machineId: string, samples: LiveSample[]): void {
    if (!samples.length) return;
    let m = this.latest.get(machineId);
    if (!m) this.latest.set(machineId, (m = new Map()));
    const changed = new Set<string>();
    for (const s of samples) {
      const cur = m.get(s.key);
      if (cur && cur.seq >= s.seq) continue;
      m.set(s.key, { value: s.value, quality: s.quality, sourceTime: s.sourceTime, serverTime: s.serverTime, seq: s.seq });
      changed.add(s.key);
    }
    if (changed.size) this.bus.emit(`samples:${machineId}`, changed);
  }

  get(machineId: string, key: string): Latest | undefined {
    return this.latest.get(machineId)?.get(key);
  }

  seed(machineId: string, key: string, v: Latest): void {
    let m = this.latest.get(machineId);
    if (!m) this.latest.set(machineId, (m = new Map()));
    const cur = m.get(key);
    if (!cur || cur.seq < v.seq) m.set(key, v);
  }

  // ---------------------------------------------------------------- gateway sync state

  syncState(machineId: string): SyncState | undefined {
    return this.sync.get(machineId);
  }

  /**
   * Record one sync: nodes the gateway was monitoring (sent last time) and the ones it reported missing.
   * Returns the state for the caller to update sentNodes after building the new instructions.
   */
  recordSync(machineId: string, connected: boolean, missingNodes: string[]): SyncState {
    let s = this.sync.get(machineId);
    if (!s) this.sync.set(machineId, (s = { lastSyncAt: 0, connected: false, sentNodes: new Set(), checked: new Map() }));
    s.lastSyncAt = Date.now();
    s.connected = connected;
    if (connected) {
      const missing = new Set(missingNodes);
      for (const id of s.sentNodes) s.checked.set(id, !missing.has(id));
      for (const id of missing) s.checked.set(id, false);
    }
    return s;
  }

  /**
   * Age of a value: OPC UA subscriptions only report changes, so a value is current as of the last sync
   * while the gateway is connected and was monitoring its node; otherwise as of its gateway receive time.
   */
  ageMs(machineId: string, nodeId: string | undefined, l: Latest, now = Date.now()): number {
    const s = this.sync.get(machineId);
    const received = Date.parse(l.serverTime);
    let at = Number.isFinite(received) ? received : now;
    if (s && s.connected && nodeId && s.sentNodes.has(nodeId) && s.checked.get(nodeId) !== false && l.quality.startsWith('Good')) {
      at = Math.max(at, s.lastSyncAt);
    }
    return Math.max(0, now - at);
  }
}
