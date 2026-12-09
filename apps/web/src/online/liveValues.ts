/**
 * Pure helpers for live values (R3): merging SSE `values` events, staleness, quality and display
 * formats. Display only: nothing here (or anywhere in the web app) can change a PLC value.
 */
import type { LiveValue, WatchTable } from '@technician/api-contract';

export type LiveFormat = NonNullable<WatchTable['keys'][number]['format']>;

/** One live value as the view keeps it: the event's value plus when this client received it. */
export interface LiveCell {
  key: string;
  value: LiveValue['value'];
  quality: string;
  sourceTime?: string;
  /** Age reported by the server when it sent the value (ms). */
  ageMs: number;
  /** Client clock (ms) when the event arrived. */
  receivedAt: number;
}

/** A stream that said nothing (no values, no status) for this long is treated as gone. */
export const STREAM_SILENCE_MS = 12_000;

/**
 * Merge one `values` event into the current map. Returns a new map (React state), keeps keys the
 * event does not mention, and lets a later entry for the same key in one event win.
 * Entries with no key are ignored.
 */
export function mergeValues(prev: ReadonlyMap<string, LiveCell>, incoming: readonly LiveValue[], receivedAt: number): Map<string, LiveCell> {
  const next = new Map(prev);
  for (const v of incoming) {
    if (!v || typeof v.key !== 'string' || !v.key) continue;
    next.set(v.key, {
      key: v.key,
      value: v.value ?? null,
      quality: v.quality || 'Bad',
      sourceTime: v.sourceTime,
      ageMs: Number.isFinite(v.ageMs) && v.ageMs > 0 ? v.ageMs : 0,
      receivedAt,
    });
  }
  return next;
}

/** Drop values of keys that are no longer subscribed (block change). Same map when nothing changes. */
export function keepKeys(prev: Map<string, LiveCell>, keys: ReadonlySet<string>): Map<string, LiveCell> {
  let changed = false;
  const next = new Map<string, LiveCell>();
  for (const [k, c] of prev) {
    if (keys.has(k)) next.set(k, c);
    else changed = true;
  }
  return changed ? next : prev;
}

/** Age of a value now: the server's age at send time plus the time since it arrived. */
export function cellAge(cell: LiveCell, now: number): number {
  return cell.ageMs + Math.max(0, now - cell.receivedAt);
}

/**
 * A value is stale (greyed, clock icon) when
 * - the connection is not live (gateway not connected), or
 * - the stream has been silent (no values and no status) for longer than max(3x sampling, 12 s), or
 * - the server sent it already old (more than max(3x sampling, 5 s): the gateway syncs about once a second)
 *   and no "connected" status has confirmed it since.
 * Values are only sent on change, so an unchanged value stays current while the connection is confirmed:
 * a push button that has not been pressed for an hour is not stale.
 */
export function isStale(
  cell: LiveCell,
  now: number,
  samplingMs: number,
  opts: { lastMessageAt?: number; connected?: boolean; connectedAt?: number } = {},
): boolean {
  if (opts.connected === false) return true;
  const limit = 3 * Math.max(1, samplingMs);
  const last = Math.max(opts.lastMessageAt ?? 0, cell.receivedAt);
  if (now - last > Math.max(limit, STREAM_SILENCE_MS)) return true;
  const confirmed = opts.connectedAt !== undefined && opts.connectedAt >= cell.receivedAt;
  return cell.ageMs > Math.max(limit, MIN_AGE_LIMIT_MS) && !confirmed;
}

/** Floor for the "sent already old" check: the gateway delivers about once a second. */
export const MIN_AGE_LIMIT_MS = 5000;

/** OPC UA status code names: Good, Good_Overload ... count as good; Uncertain_* and Bad_* do not. */
export function isGood(quality: string | undefined): boolean {
  return !!quality && /^Good/i.test(quality);
}

/** The gateway has subscribed but no value has arrived yet (shown as "…", not as a fault). */
export function isWaiting(quality: string | undefined): boolean {
  return quality === 'Bad_WaitingForInitialData';
}

/** Boolean view of a value (TRUE/FALSE), undefined for non-boolean values. */
export function boolOf(value: LiveValue['value'] | undefined): boolean | undefined {
  if (typeof value === 'boolean') return value;
  return undefined;
}

function trimReal(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  const abs = Math.abs(n);
  const s = abs !== 0 && (abs >= 1e7 || abs < 1e-3) ? n.toExponential(3) : n.toFixed(3);
  return s.includes('e') ? s : s.replace(/\.?0+$/, '');
}

/** Display text of a value in a watch-table format. Booleans are always 1/0 (never colour only). */
export function formatLive(value: LiveValue['value'] | undefined, format: LiveFormat = 'auto'): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? '1' : '0';
  if (typeof value === 'string') return value;
  switch (format) {
    case 'bool':
      return value !== 0 ? '1' : '0';
    case 'dec':
      return String(Math.trunc(value));
    case 'hex':
      return `16#${(Math.trunc(value) >>> 0).toString(16).toUpperCase()}`;
    case 'bin':
      return `2#${(Math.trunc(value) >>> 0).toString(2)}`;
    case 'real':
      return trimReal(value);
    default:
      return Number.isInteger(value) ? String(value) : trimReal(value);
  }
}

/** "Varför inte?" live: is the condition met (value equals what the root needs)? */
export type Satisfaction = 'yes' | 'no' | 'unknown';

/**
 * `need` already includes negation (see flattenCone): a negated contact needs 0.
 * Unknown when there is no value, the quality is not Good, or the value is not boolean.
 */
export function coneSatisfaction(need: 0 | 1, cell: Pick<LiveCell, 'value' | 'quality'> | undefined): Satisfaction {
  if (!cell || !isGood(cell.quality)) return 'unknown';
  const b = boolOf(cell.value);
  if (b === undefined) return 'unknown';
  return (b ? 1 : 0) === need ? 'yes' : 'no';
}
