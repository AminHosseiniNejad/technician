/** Machine states from the run bit / mode tag, and stops from run-bit falling edges or the stop list. */
import type { MachineState, StateConfig, Stop } from '@technician/api-contract';
import type { StateSegment, StopListEntry, TagSample } from './types.js';
import { hash, iso, ms, normKey } from './util.js';

export function isTruthy(v: string): boolean {
  const s = v.trim().toLowerCase();
  if (/^(true|on|yes|ja|sant|wahr)$/.test(s)) return true;
  const n = Number(s.replace(',', '.'));
  return Number.isFinite(n) && n !== 0;
}

function normValue(v: string): string {
  const s = v.trim();
  const n = Number(s.replace(',', '.'));
  return s !== '' && Number.isFinite(n) ? String(n) : s.toLowerCase();
}

function modeState(cfg: StateConfig, value: string | undefined): MachineState | undefined {
  if (value === undefined || !cfg.modeMap) return undefined;
  const direct = cfg.modeMap[value];
  if (direct) return direct;
  const nv = normValue(value);
  for (const [k, s] of Object.entries(cfg.modeMap)) if (normValue(k) === nv) return s;
  return undefined;
}

/** A sorted state timeline with a lookup. */
export class StateTimeline {
  readonly segments: StateSegment[];
  private readonly starts: number[];
  private readonly ends: number[];

  constructor(segments: StateSegment[]) {
    this.segments = segments;
    this.starts = segments.map((s) => ms(s.start));
    this.ends = segments.map((s) => ms(s.end));
  }

  at(t: number): MachineState {
    let lo = 0;
    let hi = this.starts.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.starts[mid]! <= t) {
        found = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    if (found < 0 || t >= this.ends[found]!) return 'unknown';
    return this.segments[found]!.state;
  }

  /** States seen in [from, to]. */
  during(from: number, to: number): Set<MachineState> {
    const out = new Set<MachineState>();
    this.segments.forEach((s, i) => {
      if (this.starts[i]! < to && this.ends[i]! > from) out.add(s.state);
    });
    return out;
  }

  /** Total production time in ms. */
  productionMs(): number {
    let sum = 0;
    this.segments.forEach((s, i) => {
      if (s.state === 'production') sum += this.ends[i]! - this.starts[i]!;
    });
    return sum;
  }
}

function samplesOf(tagLog: TagSample[], tag: string | undefined): { t: number; v: string }[] {
  if (!tag) return [];
  const k = normKey(tag);
  return tagLog
    .filter((s) => normKey(s.tag) === k)
    .map((s) => ({ t: ms(s.at), v: s.value, row: s.row }))
    .sort((a, b) => a.t - b.t || a.row - b.row)
    .map(({ t, v }) => ({ t, v }));
}

/**
 * State from the run bit and mode tag:
 * - the mode maps to a non-production state (setup, maintenance, manual, stopped) -> that state;
 * - else the run bit decides: 1 = production, 0 = stopped;
 * - else a mode mapped to production -> production; else unknown.
 * Without run/mode samples but with a stop list: production between listed stops,
 * 'stopped' during unplanned and 'maintenance' during planned ones (within the data span).
 */
export function buildStates(
  tagLog: TagSample[],
  cfg: StateConfig,
  stopList: StopListEntry[],
  span: { from: number; to: number },
): StateTimeline {
  const run = samplesOf(tagLog, cfg.runTag);
  const mode = samplesOf(tagLog, cfg.modeTag);
  const segs: { t: number; state: MachineState }[] = [];
  if (run.length || mode.length) {
    const events = [...run.map((s) => ({ ...s, kind: 'run' as const })), ...mode.map((s) => ({ ...s, kind: 'mode' as const }))].sort(
      (a, b) => a.t - b.t || (a.kind === b.kind ? 0 : a.kind === 'mode' ? -1 : 1),
    );
    let r: boolean | undefined;
    let m: string | undefined;
    for (const e of events) {
      if (e.kind === 'run') r = isTruthy(e.v);
      else m = e.v;
      const ms_ = modeState(cfg, m);
      const state: MachineState =
        ms_ && ms_ !== 'production' ? ms_ : r !== undefined ? (r ? 'production' : 'stopped') : (ms_ ?? 'unknown');
      const last = segs[segs.length - 1];
      if (last && last.t === e.t) last.state = state;
      else if (!last || last.state !== state) segs.push({ t: e.t, state });
    }
  } else if (stopList.length) {
    const stops = [...stopList].sort((a, b) => ms(a.start) - ms(b.start));
    let cursor = Math.min(span.from, ms(stops[0]!.start));
    for (const s of stops) {
      const st = ms(s.start);
      const en = s.end ? ms(s.end) : st + 60000;
      if (st > cursor) segs.push({ t: cursor, state: 'production' });
      segs.push({ t: Math.max(st, cursor), state: s.planned ? 'maintenance' : 'stopped' });
      cursor = Math.max(cursor, en);
    }
    segs.push({ t: cursor, state: 'production' });
  }
  const end = Math.max(span.to, segs.length ? segs[segs.length - 1]!.t : span.to) + 1;
  const segments: StateSegment[] = segs.map((s, i) => ({
    start: iso(s.t),
    end: iso(i + 1 < segs.length ? segs[i + 1]!.t : end),
    state: s.state,
  }));
  return new StateTimeline(segments.filter((s) => s.start !== s.end));
}

export const stopId = (startIso: string) => `stop_${hash('stop', startIso)}`;

/**
 * Stops: run-bit falling edges whose low time lasts >= minStopSeconds (default 60), enriched from
 * the stop list (nearest entry within 5 min gives planned + documented cause). Planned also when the
 * mode shows setup or maintenance during the stop. Stop-list rows without a matching edge are added
 * as 'stop-list' stops (all of them when there is no run tag).
 */
export function buildStops(tagLog: TagSample[], cfg: StateConfig, stopList: StopListEntry[], timeline: StateTimeline, dataTo: number): Stop[] {
  const minMs = (cfg.minStopSeconds ?? 60) * 1000;
  const run = samplesOf(tagLog, cfg.runTag);
  const stops: Stop[] = [];
  let prev: boolean | undefined;
  let fallAt: number | undefined;
  for (const s of run) {
    const v = isTruthy(s.v);
    if (prev === true && !v) fallAt = s.t;
    if (v && fallAt !== undefined) {
      if (s.t - fallAt >= minMs) stops.push(mkStop(fallAt, s.t, 'run-tag'));
      fallAt = undefined;
    }
    prev = v;
  }
  if (fallAt !== undefined && dataTo - fallAt >= minMs) stops.push(mkStop(fallAt, undefined, 'run-tag'));

  for (const st of stops) {
    const a = ms(st.start);
    const states = timeline.during(a, st.end ? ms(st.end) : a + minMs);
    st.planned = states.has('setup') || states.has('maintenance');
  }
  const used = new Set<StopListEntry>();
  const list = [...stopList].sort((a, b) => ms(a.start) - ms(b.start) || a.row - b.row);
  for (const st of stops) {
    const a = ms(st.start);
    let best: StopListEntry | undefined;
    let bestD = 5 * 60000 + 1;
    for (const e of list) {
      if (used.has(e)) continue;
      const d = Math.abs(ms(e.start) - a);
      if (d < bestD) {
        bestD = d;
        best = e;
      }
    }
    if (best) {
      used.add(best);
      st.planned = st.planned || best.planned;
      if (best.cause) st.documentedCause = best.cause;
    }
  }
  for (const e of list) {
    if (used.has(e)) continue;
    const st = mkStop(ms(e.start), e.end ? ms(e.end) : undefined, 'stop-list');
    st.planned = e.planned;
    if (e.cause) st.documentedCause = e.cause;
    stops.push(st);
  }
  return stops.sort((x, y) => ms(x.start) - ms(y.start) || x.id.localeCompare(y.id));
}

function mkStop(start: number, end: number | undefined, source: Stop['source']): Stop {
  const s: Stop = { id: stopId(iso(start)), start: iso(start), planned: false, source };
  if (end !== undefined) {
    s.end = iso(end);
    s.durationMs = end - start;
  }
  return s;
}
