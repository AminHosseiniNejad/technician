/**
 * Pure trend chart geometry (plain SVG paths). The API already downsamples with min/max per bucket;
 * the client downsamples again to the pixel width (live tail, long ranges) and keeps min/max so
 * that short pulses stay visible: a band for analog values, a full-height tick for booleans.
 */
import type { SampleSeries } from '@technician/api-contract';

export interface Pt {
  t: number;
  v: number | null;
  min?: number;
  max?: number;
}

const num = (v: number | boolean | null | undefined): number | null => (v === null || v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : Number.isFinite(v) ? v : null);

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
 * Line through the values (gaps at nulls start a new subpath) and a min/max band polygon per
 * contiguous run of points. The band is '' when no point carries a wider min/max than its value.
 */
export function seriesPaths(points: readonly Pt[], f: Frame): { line: string; band: string } {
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
  for (const p of points) {
    if (p.v === null) {
      pen = false;
      flush();
      continue;
    }
    line.push(`${pen ? 'L' : 'M'} ${xOf(f, p.t)} ${yOf(f, p.v)}`);
    pen = true;
    run.push(p);
  }
  flush();
  return { line: line.join(' '), band: bands.join(' ') };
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
