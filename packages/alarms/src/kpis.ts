/** KPIs (ISA-18.2 / EEMUA 191 as reference only) and data quality per file. */
import type { AlarmCategory, AlarmKpis, AlarmOccurrence, Stop } from '@technician/api-contract';
import type { PairingStats } from './occurrences.js';
import type { StateTimeline } from './states.js';
import type { AlarmRecord, StopListEntry, TagSample, TimeFlag } from './types.js';
import { compareIds, iso, ms } from './util.js';
import { isoWeek } from './time.js';

export interface KpiInput {
  occs: AlarmOccurrence[];
  /** Raise times (ms), same order as occs (ascending). */
  t: number[];
  /** No clear and no later raise of the same alarm. */
  openAtEnd: boolean[];
  from: number;
  to: number;
  floods: { start: number; end: number; idx: number[] }[];
  stops: Stop[];
  timeline: StateTimeline;
  records: AlarmRecord[];
  tagLog: TagSample[];
  stopList: StopListEntry[];
  pairing: PairingStats;
}

const CATS: AlarmCategory[] = ['N1', 'N2', 'N3', 'N4', 'N5', 'X1', 'X2'];
const r2 = (x: number) => Math.round(x * 100) / 100;

function productionWithin(timeline: StateTimeline, a: number, b: number): number {
  let sum = 0;
  for (const s of timeline.segments) {
    if (s.state !== 'production') continue;
    const lo = Math.max(a, ms(s.start));
    const hi = Math.min(b, ms(s.end));
    if (hi > lo) sum += hi - lo;
  }
  return sum;
}

/**
 * Data quality score per file, 100 minus:
 * - gaps (alarm logs only): 5 per gap with > 1 h of production and no row (max 30)
 * - out-of-order rows: 3 each (max 30)
 * - buffer overflow messages: 15 each (max 30)
 * - rows in the repeated autumn hour: 5 once
 * - alarm logs: raises without a clear (lost rows) 1 per 10 (max 10)
 */
function dataQuality(k: KpiInput): AlarmKpis['dataQuality'] {
  type Group = { kind: 'alarm-log' | 'tag-log' | 'stops'; times: number[]; flags: (TimeFlag | undefined)[]; overflow: number };
  const groups = new Map<string, Group>();
  const add = (id: string, kind: Group['kind'], at: string, flag: TimeFlag | undefined, overflow = false) => {
    let g = groups.get(id);
    if (!g) groups.set(id, (g = { kind, times: [], flags: [], overflow: 0 }));
    g.times.push(ms(at));
    g.flags.push(flag);
    if (overflow) g.overflow++;
  };
  for (const r of k.records) add(r.fileId ?? 'alarm-log', 'alarm-log', r.at, r.timeFlag, r.overflow && r.event === 'raise');
  for (const s of k.tagLog) add(s.fileId ?? 'tag-log', 'tag-log', s.at, s.timeFlag);
  for (const s of k.stopList) add(s.fileId ?? 'stops', 'stops', s.start, s.timeFlag);
  const alarmFiles = [...groups.values()].filter((g) => g.kind === 'alarm-log').length;

  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([fileId, g]) => {
      const issues: string[] = [];
      let score = 100;
      if (g.kind === 'alarm-log') {
        const ts = [...g.times].sort((a, b) => a - b);
        let gaps = 0;
        let longest = 0;
        for (let i = 1; i < ts.length; i++) {
          const prod = productionWithin(k.timeline, ts[i - 1]!, ts[i]!);
          if (prod > 3600000) {
            gaps++;
            longest = Math.max(longest, ts[i]! - ts[i - 1]!);
          }
        }
        if (gaps) {
          issues.push(`${gaps} gap(s) over 1 h during production without any row (longest ${r2(longest / 3600000)} h)`);
          score -= Math.min(30, gaps * 5);
        }
        if (g.overflow) {
          issues.push(`${g.overflow} buffer overflow message(s): alarms may be missing`);
          score -= Math.min(30, g.overflow * 15);
        }
        if (alarmFiles === 1 && k.pairing.missingClears + k.pairing.orphanClears > 0) {
          issues.push(`${k.pairing.missingClears} raise(s) without a clear, ${k.pairing.orphanClears} clear(s) without a raise`);
          score -= Math.min(10, Math.floor((k.pairing.missingClears + k.pairing.orphanClears) / 10));
        }
      }
      const ooo = g.flags.filter((f) => f === 'out-of-order').length;
      if (ooo) {
        issues.push(`${ooo} row(s) out of time order (clock set back or drift)`);
        score -= Math.min(30, ooo * 3);
      }
      const dst = g.flags.filter((f) => f === 'dst-ambiguous').length;
      if (dst) {
        issues.push(`${dst} row(s) in the repeated autumn hour; times resolved from row order`);
        score -= 5;
      }
      return { fileId, score: Math.max(0, Math.min(100, score)), issues };
    });
}

export function computeKpis(k: KpiInput): AlarmKpis {
  const { occs, t } = k;
  const spanMs = Math.max(k.to - k.from, 1);
  let peak = 0;
  for (let i = 0, j = 0; i < t.length; i++) {
    if (j < i) j = i;
    while (j < t.length && t[j]! < t[i]! + 600000) j++;
    peak = Math.max(peak, j - i);
  }
  const floodMs = k.floods.reduce((s, f) => s + (f.end - f.start), 0);
  const standing = occs.filter((_, i) => k.openAtEnd[i] && k.to - t[i]! > 24 * 3600000).length;

  const byAlarm = new Map<string, number[]>();
  occs.forEach((o, i) => {
    const l = byAlarm.get(o.alarmId);
    if (l) l.push(i);
    else byAlarm.set(o.alarmId, [i]);
  });
  const chattering: AlarmKpis['chattering'] = [];
  for (const [alarmId, list] of byAlarm) {
    let chatterRaises = 0;
    const inCluster = new Set<number>();
    for (let a = 0, b = 0; a < list.length; a++) {
      if (b < a) b = a;
      while (b + 1 < list.length && t[list[b + 1]!]! - t[list[a]!]! <= 60000) b++;
      if (b - a + 1 >= 3) for (let x = a; x <= b; x++) inCluster.add(x);
    }
    chatterRaises = inCluster.size;
    if (chatterRaises) chattering.push({ alarmId, text: occs[list[0]!]!.text, count: chatterRaises });
  }
  chattering.sort((a, b) => b.count - a.count || compareIds(a.alarmId, b.alarmId));

  const badActors = [...byAlarm.entries()]
    .map(([alarmId, list]) => {
      const cc = new Map<AlarmCategory, number>();
      for (const i of list) cc.set(occs[i]!.category, (cc.get(occs[i]!.category) ?? 0) + 1);
      const category = [...cc.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]![0];
      return { alarmId, text: occs[list[0]!]!.text, count: list.length, category };
    })
    .sort((a, b) => b.count - a.count || compareIds(a.alarmId, b.alarmId))
    .slice(0, 10);

  const byCategory = Object.fromEntries(CATS.map((c) => [c, 0])) as Record<AlarmCategory, number>;
  for (const o of occs) byCategory[o.category]++;
  const hidden = byCategory.N1 + byCategory.N2 + byCategory.N3 + byCategory.N4;

  const weeks = new Map<string, { week: string; count: number; stops: number; x1: number }>();
  const wk = (u: number) => {
    const w = isoWeek(u);
    let e = weeks.get(w);
    if (!e) weeks.set(w, (e = { week: w, count: 0, stops: 0, x1: 0 }));
    return e;
  };
  occs.forEach((o, i) => {
    const e = wk(t[i]!);
    e.count++;
    if (o.category === 'X1') e.x1++;
  });
  for (const s of k.stops) wk(ms(s.start)).stops++;

  return {
    from: iso(k.from),
    to: iso(k.to),
    avgPer10Min: r2(occs.length / (spanMs / 600000)),
    peakPer10Min: peak,
    percentTimeInFlood: r2((floodMs / spanMs) * 100),
    floods: k.floods.length,
    standing,
    chattering,
    badActors,
    byCategory,
    hiddenShare: occs.length ? r2(hidden / occs.length) : 0,
    dataQuality: dataQuality(k),
    weekly: [...weeks.values()].sort((a, b) => a.week.localeCompare(b.week)),
  };
}
