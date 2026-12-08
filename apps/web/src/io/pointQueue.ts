/**
 * Send queue for loop-check point results. A tablet in a cabinet often has a flaky
 * connection: every result goes into this queue first (memory + localStorage), and is sent
 * in order with retry and backoff. Only user-entered results are stored, never API responses.
 *
 * Pure logic: storage, API and clock are injected.
 */
import type { LoopCheck, LoopPointInput } from '@technician/api-contract';

export interface PendingPoint {
  checkId: string;
  key: string;
  /** Owner: only this user's session sends it. */
  userId: string;
  input: LoopPointInput;
  queuedAt: string;
  attempts: number;
  /** Epoch ms; no automatic attempt before this. */
  nextAttemptAt: number;
  lastError?: string;
  /** Refused by the server (4xx other than 401/408/429): not retried automatically. */
  rejected?: boolean;
}

export interface PointStore {
  load(): PendingPoint[];
  save(all: PendingPoint[]): void;
}

export type SendPoint = (checkId: string, key: string, input: LoopPointInput) => Promise<LoopCheck>;

export interface FlushResult {
  sent: number;
  failed: number;
  /** Latest check state returned by the server, per check id. */
  checks: Map<string, LoopCheck>;
}

/** 2 s, 4 s, 8 s ... capped at 60 s. */
export function backoffMs(attempts: number): number {
  return Math.min(60_000, 1000 * 2 ** Math.max(1, attempts));
}

function classify(e: unknown): 'retry' | 'rejected' {
  const status = (e as { status?: number })?.status ?? 0;
  if (status === 0 || status >= 500 || status === 401 || status === 408 || status === 429) return 'retry';
  return 'rejected';
}

export class PointQueue {
  private items: PendingPoint[];
  private listeners = new Set<() => void>();
  private flushing: Promise<FlushResult> | null = null;

  constructor(
    private store: PointStore,
    private send: SendPoint,
    private now: () => number = () => Date.now(),
  ) {
    this.items = store.load();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private changed() {
    this.store.save(this.items);
    for (const fn of this.listeners) fn();
  }

  /** Adds or replaces the pending result for this point; it is due at once. */
  enqueue(checkId: string, key: string, userId: string, input: LoopPointInput): void {
    this.items = this.items.filter((p) => !(p.checkId === checkId && p.key === key));
    this.items.push({ checkId, key, userId, input, queuedAt: new Date(this.now()).toISOString(), attempts: 0, nextAttemptAt: this.now() });
    this.changed();
  }

  pending(checkId?: string): PendingPoint[] {
    return this.items.filter((p) => !checkId || p.checkId === checkId);
  }

  get(checkId: string, key: string): PendingPoint | undefined {
    return this.items.find((p) => p.checkId === checkId && p.key === key);
  }

  discard(checkId: string, key: string): void {
    this.items = this.items.filter((p) => !(p.checkId === checkId && p.key === key));
    this.changed();
  }

  /** Make every item (also rejected ones) due now, e.g. on "Skicka nu" or when back online. */
  retryAll(): void {
    const t = this.now();
    this.items = this.items.map((p) => ({ ...p, nextAttemptAt: t, rejected: false }));
    this.changed();
  }

  /** Earliest time something is due, or undefined. */
  nextDue(userId: string): number | undefined {
    const due = this.items.filter((p) => p.userId === userId && !p.rejected).map((p) => p.nextAttemptAt);
    return due.length ? Math.min(...due) : undefined;
  }

  /** Sends due items of this user in queue order. Concurrent calls share one run. */
  flush(userId: string): Promise<FlushResult> {
    if (!this.flushing)
      this.flushing = this.run(userId).finally(() => {
        this.flushing = null;
      });
    return this.flushing;
  }

  private async run(userId: string): Promise<FlushResult> {
    const out: FlushResult = { sent: 0, failed: 0, checks: new Map() };
    const due = this.items.filter((p) => p.userId === userId && !p.rejected && p.nextAttemptAt <= this.now());
    for (const p of due) {
      // Re-read: the user may have replaced the result while an earlier one was being sent.
      const current = this.get(p.checkId, p.key);
      if (!current || current.queuedAt !== p.queuedAt) continue;
      try {
        const check = await this.send(p.checkId, p.key, p.input);
        out.sent++;
        out.checks.set(p.checkId, check);
        const after = this.get(p.checkId, p.key);
        if (after && after.queuedAt === p.queuedAt) this.items = this.items.filter((x) => x !== after);
        this.changed();
      } catch (e) {
        out.failed++;
        const kind = classify(e);
        const attempts = p.attempts + 1;
        this.items = this.items.map((x) =>
          x === current
            ? { ...x, attempts, lastError: (e as Error)?.message ?? String(e), rejected: kind === 'rejected', nextAttemptAt: this.now() + backoffMs(attempts) }
            : x,
        );
        this.changed();
        // Offline: the rest would fail the same way; stop and wait for the backoff.
        if (kind === 'retry' && ((e as { status?: number })?.status ?? 0) === 0) break;
      }
    }
    return out;
  }
}

/** localStorage store; falls back to memory when storage is blocked. */
export function localPointStore(storageKey = 'technician.loopQueue'): PointStore {
  let memory: PendingPoint[] = [];
  return {
    load() {
      try {
        const raw = localStorage.getItem(storageKey);
        return raw ? (JSON.parse(raw) as PendingPoint[]) : memory;
      } catch {
        return memory;
      }
    },
    save(all) {
      memory = all;
      try {
        if (all.length) localStorage.setItem(storageKey, JSON.stringify(all));
        else localStorage.removeItem(storageKey);
      } catch {
        /* memory only */
      }
    },
  };
}
