/** Timeline layout (plain SVG): time scale, ticks, state bands and one row per alarm. Pure. */
import type { AlarmOccurrence, MachineState } from '@technician/api-contract';

export interface TimeScale {
  from: number;
  to: number;
  x0: number;
  x1: number;
  /** ms -> x, clamped to [x0, x1]. */
  x(t: number): number;
  /** x -> ms. */
  t(x: number): number;
}

export function timeScale(from: number, to: number, x0: number, x1: number): TimeScale {
  const span = Math.max(1, to - from);
  const w = x1 - x0;
  return {
    from,
    to,
    x0,
    x1,
    x: (t) => x0 + (Math.min(Math.max(t, from), to) - from) * (w / span),
    t: (x) => from + ((x - x0) / w) * span,
  };
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const STEPS = [MIN, 5 * MIN, 15 * MIN, 30 * MIN, HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 7 * DAY];

/**
 * Tick times at a "nice" step (minutes .. weeks) with at most `maxTicks` ticks. Steps up to
 * 12 h align to the local clock (tz offset in minutes east of UTC, default this browser's).
 */
export function ticks(from: number, to: number, maxTicks: number, tzOffsetMin?: number): { step: number; times: number[] } {
  const span = Math.max(1, to - from);
  const step = STEPS.find((s) => span / s <= maxTicks) ?? Math.ceil(span / maxTicks / DAY) * DAY;
  const off = (tzOffsetMin ?? -new Date(from).getTimezoneOffset()) * MIN;
  let first = Math.ceil((from + off) / step) * step - off;
  const times: number[] = [];
  for (; first <= to; first += step) times.push(first);
  return { step, times };
}

export interface StateBand {
  state: MachineState;
  x: number;
  w: number;
  start: string;
  end: string;
}

export interface Bar {
  occ: AlarmOccurrence;
  x: number;
  w: number;
  /** Still active at the end of the data, or the range: drawn to the right edge. */
  open: boolean;
}

export interface AlarmRow {
  alarmId: string;
  text: string;
  y: number;
  bars: Bar[];
}

export interface TimelineLayout {
  bands: StateBand[];
  rows: AlarmRow[];
  /** y of the first alarm row (below the state lane). */
  rowsTop: number;
  height: number;
}

export interface LayoutOptions {
  /** Minimum bar width so short alarms stay visible and tappable. */
  minBar?: number;
  rowHeight?: number;
  laneHeight?: number;
  top?: number;
}

/**
 * State lane bands and one row per alarm id. Rows are ordered by their first raise in the range
 * (reading order: what happened first is on top). Bars run raise -> clear (open ones to the edge).
 */
export function layoutTimeline(
  occs: readonly AlarmOccurrence[],
  states: readonly { start: string; end: string; state: MachineState }[],
  scale: TimeScale,
  opts: LayoutOptions = {},
): TimelineLayout {
  const minBar = opts.minBar ?? 4;
  const rowHeight = opts.rowHeight ?? 28;
  const laneHeight = opts.laneHeight ?? 32;
  const top = opts.top ?? 24;
  const ms = (s: string) => new Date(s).getTime();

  const bands: StateBand[] = [];
  for (const s of states) {
    const a = ms(s.start);
    const b = ms(s.end);
    if (b <= scale.from || a >= scale.to) continue;
    const x = scale.x(a);
    const w = scale.x(b) - x;
    if (w <= 0) continue;
    // Merge neighbours of the same state (the API may split at range or day boundaries).
    const last = bands[bands.length - 1];
    if (last && last.state === s.state && Math.abs(last.x + last.w - x) < 0.5) {
      last.w = x + w - last.x;
      last.end = s.end;
    } else bands.push({ state: s.state, x, w, start: s.start, end: s.end });
  }

  const sorted = [...occs].sort((a, b) => a.raisedAt.localeCompare(b.raisedAt) || a.id.localeCompare(b.id));
  const byAlarm = new Map<string, AlarmRow>();
  const rowsTop = top + laneHeight + 8;
  for (const o of sorted) {
    let row = byAlarm.get(o.alarmId);
    if (!row) {
      row = { alarmId: o.alarmId, text: o.text, y: rowsTop + byAlarm.size * rowHeight, bars: [] };
      byAlarm.set(o.alarmId, row);
    }
    const a = ms(o.raisedAt);
    const open = !o.clearedAt;
    const b = o.clearedAt ? ms(o.clearedAt) : scale.to;
    const x = scale.x(a);
    const w = Math.max(minBar, scale.x(b) - x);
    row.bars.push({ occ: o, x: Math.min(x, scale.x1 - minBar), w, open });
  }
  const rows = [...byAlarm.values()];
  return { bands, rows, rowsTop, height: rowsTop + rows.length * rowHeight + 8 };
}

/** Shorten a label to `max` characters with an ellipsis. */
export const clip = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, Math.max(1, max - 1))}…`);
