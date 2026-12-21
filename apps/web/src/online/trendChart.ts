/**
 * Pure trend chart geometry (plain SVG paths). The API already downsamples with min/max per bucket;
 * the client downsamples again to the pixel width (live tail, long ranges) and keeps min/max so
 * that short pulses stay visible: a band for analog values, a full-height tick for booleans.
 */
import type { SampleSeries } from '@tagzon/api-contract';

export interface Pt {
  t: number;
  v: number | null;
  min?: number;
  max?: number;
}

export const num = (v: number | boolean | string | null | undefined): number | null =>
  typeof v === 'string' ? null : numOf(v);
const numOf = (v: number | boolean | null | undefined): number | null => (v === null || v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : Number.isFinite(v) ? v : null);

/** Series points as numbers (TRUE = 1), sorted by time; invalid timestamps dropped. */
export function toPoints(series: Pick<SampleSeries, 'points'>): Pt[] {
  const out: Pt[] = [];
  for (const p of series.points) {
    const t = Date.parse(p.t);
    if (!Number.isFinite(t)) continue;
    const v = num(p.v);
    const pt: Pt = { t, v };
    if (p.min !== undefined) pt.min = p.min;
    if (p.max !== undefined) pt.max = p.max;
    out.push(pt);
  }
  return out.sort((a, b) => a.t - b.t);
}

/** True when every non-null value is a boolean (the series is drawn as a step lane). */
export function isBoolSeries(series: Pick<SampleSeries, 'points'>): boolean {
  let any = false;
  for (const p of series.points) {
    if (p.v === null) continue;
    if (typeof p.v !== 'boolean') return false;
    any = true;
  }
  return any;
}

/**
 * Min/max-per-bucket downsampling to at most `buckets` points in [t0, t1). Each output point sits
 * at the bucket's last sample time, carries the last value and the min/max of everything in the
 * bucket (including incoming min/max). Points outside the range are dropped. Null values are kept
 * as gaps (a bucket with only nulls yields a null point).
 */
export function downsample(points: readonly Pt[], t0: number, t1: number, buckets: number): Pt[] {
  const n = Math.max(1, Math.floor(buckets));
  const span = Math.max(1, t1 - t0);
  const inRange = points.filter((p) => p.t >= t0 && p.t <= t1);
  if (inRange.length <= n) return inRange.map((p) => ({ ...p }));
  const out: Pt[] = [];
  let cur: { idx: number; pt: Pt } | null = null;
  for (const p of inRange) {
    const idx = Math.min(n - 1, Math.floor(((p.t - t0) / span) * n));
    const lo = p.v === null ? undefined : Math.min(p.v, p.min ?? p.v);
    const hi = p.v === null ? undefined : Math.max(p.v, p.max ?? p.v);
    if (!cur || cur.idx !== idx) {
      if (cur) out.push(cur.pt);
      cur = { idx, pt: { t: p.t, v: p.v, ...(lo !== undefined ? { min: lo, max: hi } : {}) } };
      continue;
    }
    const pt = cur.pt;
    pt.t = p.t;
    if (p.v !== null) pt.v = p.v;
    if (lo !== undefined) {
      pt.min = pt.min === undefined ? lo : Math.min(pt.min, lo);
      pt.max = pt.max === undefined ? hi : Math.max(pt.max!, hi!);
    }
  }
  if (cur) out.push(cur.pt);
  return out;
}

export interface Frame {
  t0: number;
  t1: number;
  x0: number;
  x1: number;
  /** Top (vMax) and bottom (vMin) pixel rows. */
  yTop: number;
  yBottom: number;
  vMin: number;
  vMax: number;
}

const r1 = (n: number) => Math.round(n * 10) / 10;

export function xOf(f: Frame, t: number): number {
  const span = Math.max(1, f.t1 - f.t0);
  return r1(f.x0 + ((Math.min(f.t1, Math.max(f.t0, t)) - f.t0) / span) * (f.x1 - f.x0));
}

export function yOf(f: Frame, v: number): number {
  const span = f.vMax - f.vMin || 1;
  return r1(f.yBottom - ((v - f.vMin) / span) * (f.yBottom - f.yTop));
}

/** Value range with 5 % padding; a flat series gets ±1 so it sits mid-height. */
export function valueExtent(points: readonly Pt[]): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of points) {
    if (p.v === null) continue;
    lo = Math.min(lo, p.v, p.min ?? p.v);
    hi = Math.max(hi, p.v, p.max ?? p.v);
  }
  if (!Number.isFinite(lo)) return [0, 1];
  if (lo === hi) return [lo - 1, hi + 1];
  const pad = (hi - lo) * 0.05;
  return [lo - pad, hi + pad];
}

/**
 * Step line through the values and a min/max band polygon per contiguous run of points. The band is '' when no
 * point carries a wider min/max than its value.
 *
 * The gateway reports a value when it changes (OPC UA subscription, Web API / S7 polling on change), so a value
 * holds until the next sample: the line runs flat to the next sample's time and steps there, like a PLC or HMI
 * trend (a straight line between two samples would show a ramp that never happened). A bad-quality / missing value
 * (null) ends the run at its time; the last value runs on to tEnd (now, or the end of the window) when given.
 */
export function seriesPaths(points: readonly Pt[], f: Frame, tEnd?: number): { line: string; band: string } {
  const line: string[] = [];
  const bands: string[] = [];
  let run: Pt[] = [];
  let pen = false;
  const flush = () => {
    if (run.length && run.some((p) => (p.min !== undefined && p.min < p.v!) || (p.max !== undefined && p.max > p.v!))) {
      const upper = run.map((p) => `${xOf(f, p.t)} ${yOf(f, p.max ?? p.v!)}`);
      const lower = run.map((p) => `${xOf(f, p.t)} ${yOf(f, p.min ?? p.v!)}`).reverse();
      bands.push(`M ${upper.join(' L ')} L ${lower.join(' L ')} Z`);
    }
    run = [];
  };
  let prev: number | null = null;
  for (const p of points) {
    const x = xOf(f, p.t);
    if (p.v === null) {
      // the previous value held until this sample said it was no longer good
      if (pen && prev !== null) line.push(`L ${x} ${yOf(f, prev)}`);
      pen = false;
      prev = null;
      flush();
      continue;
    }
    if (pen && prev !== null) line.push(`L ${x} ${yOf(f, prev)}`);
    line.push(`${pen ? 'L' : 'M'} ${x} ${yOf(f, p.v)}`);
    pen = true;
    prev = p.v;
    run.push(p);
  }
  const last = points[points.length - 1];
  if (pen && prev !== null && last && tEnd !== undefined && tEnd > last.t) line.push(`L ${xOf(f, Math.min(tEnd, f.t1))} ${yOf(f, prev)}`);
  flush();
  return { line: line.join(' '), band: bands.join(' ') };
}

/**
 * Live values (v0.17) added after the recorded samples, so a trend in "Now" mode moves with the PLC instead of
 * waiting for the next reload: one point per new value (at its PLC time), bad quality as a gap (null). Points not
 * after the last recorded one are dropped (the recorded data already has them), and so are points before t0.
 */
export function withLiveTail(recorded: readonly Pt[], tail: readonly Pt[], t0: number): Pt[] {
  const lastT = recorded.length ? recorded[recorded.length - 1]!.t : -Infinity;
  const extra = tail.filter((p) => p.t > lastT && p.t >= t0);
  return extra.length ? [...recorded, ...extra] : [...recorded];
}

/** Append a live value to a tail (only when its time is newer than the tail's last point), keeping it within maxAgeMs. */
export function appendLive(tail: readonly Pt[], p: Pt, now: number, maxAgeMs: number): Pt[] {
  const lastT = tail.length ? tail[tail.length - 1]!.t : -Infinity;
  const kept = tail.filter((x) => x.t >= now - maxAgeMs);
  return p.t > lastT ? [...kept, p] : kept;
}

/**
 * Boolean step lane: `step` is the step line (TRUE at `top`, FALSE at `bottom`), `fill` the TRUE
 * spans as rectangles, `pulses` full-height ticks for buckets that saw both 0 and 1 (a pulse
 * shorter than the bucket would otherwise vanish). The last value runs to `tEnd` (default t1).
 */
export function boolLane(points: readonly Pt[], f: Pick<Frame, 't0' | 't1' | 'x0' | 'x1'>, top: number, bottom: number, tEnd?: number): { step: string; fill: string; pulses: string } {
  const frame: Frame = { ...f, yTop: top, yBottom: bottom, vMin: 0, vMax: 1 };
  const step: string[] = [];
  const fill: string[] = [];
  const pulses: string[] = [];
  const end = tEnd ?? f.t1;
  let prevY: number | null = null;
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const x = xOf(frame, p.t);
    const nextT = i + 1 < points.length ? points[i + 1]!.t : end;
    const x2 = xOf(frame, nextT);
    if (p.v === null) {
      prevY = null;
      continue;
    }
    const y = p.v ? top : bottom;
    step.push(prevY === null ? `M ${x} ${y}` : `L ${x} ${prevY} L ${x} ${y}`);
    step.push(`L ${x2} ${y}`);
    if (p.v && x2 > x) fill.push(`M ${x} ${top} H ${x2} V ${bottom} H ${x} Z`);
    if (p.min !== undefined && p.max !== undefined && p.min < p.max) pulses.push(`M ${x} ${top} V ${bottom}`);
    prevY = y;
  }
  return { step: step.join(' '), fill: fill.join(' '), pulses: pulses.join(' ') };
}

/** Range presets of the trend view (ms). */
export const RANGES = [
  { id: '10m', ms: 10 * 60_000 },
  { id: '1h', ms: 60 * 60_000 },
  { id: '24h', ms: 24 * 60 * 60_000 },
  { id: '7d', ms: 7 * 24 * 60 * 60_000 },
] as const;
export type RangeId = (typeof RANGES)[number]['id'];

/** CSV-safe file name part. */
export const fileSafe = (s: string) => s.replace(/[^\w.-]+/g, '_').slice(0, 60);

// ---------------------------------------------------------------- v0.17 plot tools (zoom, pan, cursor)

/** Narrowest and widest time window the plot tools allow. */
export const MIN_SPAN_MS = 1000;
export const MAX_SPAN_MS = 400 * 86_400_000;

/**
 * Zoom a time window by factor (< 1 in, > 1 out) keeping `center` at the same place on screen; the span stays
 * within MIN_SPAN_MS..MAX_SPAN_MS.
 */
export function zoomTime(t0: number, t1: number, factor: number, center = (t0 + t1) / 2): [number, number] {
  const span = Math.min(MAX_SPAN_MS, Math.max(MIN_SPAN_MS, (t1 - t0) * factor));
  const r = t1 > t0 ? Math.min(1, Math.max(0, (center - t0) / (t1 - t0))) : 0.5;
  return [Math.round(center - span * r), Math.round(center + span * (1 - r))];
}

/** Zoom a value range by factor around `center` (no limits other than a positive span). */
export function zoomValue(v0: number, v1: number, factor: number, center = (v0 + v1) / 2): [number, number] {
  const span = Math.max(1e-9, (v1 - v0) * factor);
  const r = v1 > v0 ? Math.min(1, Math.max(0, (center - v0) / (v1 - v0))) : 0.5;
  return [center - span * r, center + span * (1 - r)];
}

/** Time at a pixel column (not clamped: dragging past the edges pans further). */
export function timeAtX(f: Pick<Frame, 't0' | 't1' | 'x0' | 'x1'>, x: number): number {
  return f.t0 + ((x - f.x0) / Math.max(1, f.x1 - f.x0)) * (f.t1 - f.t0);
}

/** Value at a pixel row of a panel. */
export function valueAtY(f: Pick<Frame, 'yTop' | 'yBottom' | 'vMin' | 'vMax'>, y: number): number {
  return f.vMin + ((f.yBottom - y) / Math.max(1, f.yBottom - f.yTop)) * (f.vMax - f.vMin);
}

/** The value shown at time t: the last sample at or before t (values hold); undefined before the first sample. */
export function valueAt(points: readonly Pt[], t: number): number | null | undefined {
  let lo = 0;
  let hi = points.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid]!.t <= t) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found < 0 ? undefined : points[found]!.v;
}
