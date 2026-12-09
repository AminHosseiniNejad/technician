/**
 * analyse(): records + states -> occurrences with categories, episodes, stop cards, KPIs.
 * Deterministic: inputs are sorted, ids are hashes of alarm id + time (and stop start), no clocks.
 *
 * Category rules (product draft), first match wins:
 *   N1 expected for the state, N2 consequence, N3 operator action, N4 routine message,
 *   N5 nuisance (chattering / fleeting / standing), X1 initiating, X2 unexplained.
 * ORDER NOTE: the table lists X1 after the N rules, but an alarm that is the first-out of an
 * unplanned stop (or of a flood) must be X1 even if an N rule would also match (a "routine" warning
 * that is the first thing before a stop is not routine). So the first-outs are computed first and
 * marked X1, then N1..N5 and X2 are applied to all other occurrences.
 */
import type {
  AlarmCategory,
  AlarmKpis,
  AlarmOccurrence,
  Cone,
  ConeNode,
  Episode,
  MachineState,
  Stop,
  StopCard,
} from '@technician/api-contract';
import { buildOccurrences, type PairingStats } from './occurrences.js';
import { buildStates, buildStops, type StateTimeline } from './states.js';
import { computeKpis } from './kpis.js';
import { DEFAULT_WEIGHTS, fitWeights, rank, rawCandidates, type RankContext, type RawCandidate } from './ranking.js';
import type { AnalyseInput, RankingWeights, StateSegment } from './types.js';
import { compareIds, hash, iso, median, ms, normKey } from './util.js';

export const WINDOW_BEFORE_MS = 60000;
export const WINDOW_AFTER_MS = 10000;
export const FLOOD_WINDOW_MS = 10 * 60000;
export const FLOOD_MIN = 11; // "> 10 alarms in 10 min"

export interface AnalyseResult {
  occurrences: AlarmOccurrence[];
  episodes: Episode[];
  stops: StopCard[];
  kpis: AlarmKpis;
  /** State timeline (for the occurrences view). */
  states: StateSegment[];
  ranking: RankingWeights;
  pairing: PairingStats;
}

const INFO_CLASS_RE =
  /^(warning|warnings|information|info|infos|status|system|systemmeldung(en)?|varning|varningar|meddelande(n)?|hinweis(e)?|warnung(en)?|betriebsmeldung(en)?|notice)$/i;

export function isInfoClass(cls: string | undefined): boolean {
  return !!cls && INFO_CLASS_RE.test(cls.trim());
}

/** All keys in a cone below the root (normalised). */
function coneKeySet(cone: Cone | undefined): Set<string> {
  const out = new Set<string>();
  if (!cone) return out;
  const walk = (n: ConeNode, isRoot: boolean) => {
    if (!isRoot) out.add(normKey(n.key));
    for (const c of n.children) walk(c, false);
  };
  walk(cone.root, true);
  for (const l of cone.leaves) out.add(normKey(l.key));
  out.delete(normKey(cone.root.key));
  return out;
}

function fmtS(d: number): string {
  return `${Math.round(d / 100) / 10} s`;
}

function lowerBound(arr: number[], x: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (arr[m]! < x) lo = m + 1;
    else hi = m;
  }
  return lo;
}

export function analyse(input: AnalyseInput): AnalyseResult {
  const cfg = input.states;
  const tagLog = input.tagLog ?? [];
  const stopList = input.stopList ?? [];
  const coneCache = new Map<string, Cone | undefined>();
  const coneFor = (id: string) => {
    if (!coneCache.has(id)) coneCache.set(id, input.coneFor?.(id));
    return coneCache.get(id);
  };
  const keySetCache = new Map<string, Set<string>>();
  const coneKeys = (id: string) => {
    let s = keySetCache.get(id);
    if (!s) keySetCache.set(id, (s = coneKeySet(coneFor(id))));
    return s;
  };
  const trigCache = new Map<string, string | undefined>();
  const triggerKeyOf = (id: string) => {
    if (!trigCache.has(id)) trigCache.set(id, input.triggerKeyOf?.(id));
    return trigCache.get(id);
  };
  const trig = (id: string) => normKey(triggerKeyOf(id));

  // ---- occurrences (sorted by raise time; buildOccurrences sorts records)
  const { occurrences: occs, stats: pairing } = buildOccurrences(input.records, input.hmiAlarms);
  const t = occs.map((o) => ms(o.raisedAt));
  const allTimes = [
    ...t,
    ...occs.flatMap((o) => [o.clearedAt, o.ackedAt].filter((x): x is string => !!x).map(ms)),
    ...tagLog.map((s) => ms(s.at)),
    ...stopList.flatMap((s) => [ms(s.start), ...(s.end ? [ms(s.end)] : [])]),
  ];
  const from = allTimes.length ? allTimes.reduce((a, b) => Math.min(a, b)) : 0;
  const to = input.to ? ms(input.to) : allTimes.length ? allTimes.reduce((a, b) => Math.max(a, b)) : 0;

  // ---- states and stops
  const timeline: StateTimeline = buildStates(tagLog, cfg, stopList, { from, to });
  const stops: Stop[] = buildStops(tagLog, cfg, stopList, timeline, to);
  occs.forEach((o, i) => (o.state = timeline.at(t[i]!)));

  const assigned = new Array<boolean>(occs.length).fill(false);
  const set = (i: number, category: AlarmCategory, reason: string, parentId?: string) => {
    const o = occs[i]!;
    o.category = category;
    o.reason = reason;
    if (parentId) o.parentId = parentId;
    assigned[i] = true;
  };

  /** Earliest of the given occurrences; same-ms ties broken by the code (upstream trigger wins). */
  const firstOut = (idx: number[]): { i: number; tieBrokenByCode: boolean } | undefined => {
    if (!idx.length) return undefined;
    const t0 = Math.min(...idx.map((i) => t[i]!));
    const group = idx.filter((i) => t[i] === t0).sort((a, b) => compareIds(occs[a]!.alarmId, occs[b]!.alarmId) || a - b);
    if (group.length === 1) return { i: group[0]!, tieBrokenByCode: false };
    const upstreamOf = group.map((i) => {
      const k = trig(occs[i]!.alarmId);
      return k ? group.filter((j) => j !== i && coneKeys(occs[j]!.alarmId).has(k)).length : 0;
    });
    const best = Math.max(...upstreamOf);
    const winners = group.filter((_, n) => upstreamOf[n] === best);
    if (best > 0 && winners.length === 1) return { i: winners[0]!, tieBrokenByCode: true };
    return { i: group[0]!, tieBrokenByCode: false };
  };

  // ---- 1. stop windows; first-out of an unplanned stop -> X1
  const stopWindow = new Map<string, number[]>();
  const stopFirst = new Map<string, { i: number; tieBrokenByCode: boolean }>();
  for (const s of stops) {
    const st = ms(s.start);
    const lo = lowerBound(t, st - WINDOW_BEFORE_MS);
    const hi = lowerBound(t, st + WINDOW_AFTER_MS + 1);
    const idx: number[] = [];
    for (let i = lo; i < hi; i++) idx.push(i);
    stopWindow.set(s.id, idx);
    const f = firstOut(idx);
    if (!f) continue;
    stopFirst.set(s.id, f);
    if (!s.planned && !assigned[f.i]) {
      set(
        f.i,
        'X1',
        `X1 initiating: first alarm before the unplanned stop at ${s.start} (${fmtS(t[f.i]! - st)} from the stop)${
          f.tieBrokenByCode ? '; same-time tie broken by the code' : ''
        }`,
      );
    }
  }

  // ---- 2. floods (> 10 raises in a sliding 10 min window); first of a flood -> X1
  const floods: { start: number; end: number; idx: number[] }[] = [];
  {
    let j = 0;
    let cur: { start: number; end: number } | undefined;
    const intervals: { start: number; end: number }[] = [];
    for (let i = 0; i < t.length; i++) {
      if (j < i) j = i;
      while (j < t.length && t[j]! < t[i]! + FLOOD_WINDOW_MS) j++;
      if (j - i >= FLOOD_MIN) {
        const a = t[i]!;
        const b = t[j - 1]!;
        if (cur && a <= cur.end) cur.end = Math.max(cur.end, b);
        else {
          cur = { start: a, end: b };
          intervals.push(cur);
        }
      }
    }
    for (const iv of intervals) {
      const idx: number[] = [];
      for (let i = lowerBound(t, iv.start); i < t.length && t[i]! <= iv.end; i++) idx.push(i);
      floods.push({ ...iv, idx });
    }
  }
  const floodFirst: ({ i: number; tieBrokenByCode: boolean } | undefined)[] = floods.map((f) => firstOut(f.idx));
  floods.forEach((f, n) => {
    const fo = floodFirst[n];
    if (!fo || assigned[fo.i]) return;
    const st = occs[fo.i]!.state;
    if (st !== 'production' && st !== 'unknown') return;
    set(fo.i, 'X1', `X1 initiating: first of a flood (${f.idx.length} alarms in ${fmtS(f.end - f.start)})`);
  });

  // ---- statistics for the N rules
  const byAlarm = new Map<string, number[]>();
  occs.forEach((o, i) => {
    const l = byAlarm.get(o.alarmId);
    if (l) l.push(i);
    else byAlarm.set(o.alarmId, [i]);
  });
  // Still open at the end: no clear and no later raise of the same alarm (a later raise means the clear was lost).
  const openAtEnd = new Array<boolean>(occs.length).fill(false);
  const activeMs = new Array<number | undefined>(occs.length).fill(undefined);
  for (const list of byAlarm.values()) {
    list.forEach((i, n) => {
      const o = occs[i]!;
      if (o.durationMs !== undefined) activeMs[i] = o.durationMs;
      else if (n + 1 < list.length) activeMs[i] = undefined; // lost clear: duration unknown
      else {
        openAtEnd[i] = true;
        activeMs[i] = to - t[i]!;
      }
    });
  }
  const expected = new Set((cfg.expectedOutsideProduction ?? []).map(String));
  const learnedOutside = new Map<string, number>(); // share of raises outside production
  const medianDur = new Map<string, number>();
  for (const [id, list] of byAlarm) {
    const known = list.filter((i) => occs[i]!.state !== 'unknown');
    if (known.length >= 3) learnedOutside.set(id, known.filter((i) => occs[i]!.state !== 'production').length / known.length);
    const durs = list.map((i) => occs[i]!.durationMs).filter((d): d is number => d !== undefined);
    if (durs.length >= 3) medianDur.set(id, median(durs)!);
  }
  // Usual predecessors: P precedes A (raised within 10 s before) in >= 70 % of A's raises (A >= 3 raises).
  const usualPred = new Map<string, Set<string>>();
  for (const [id, list] of byAlarm) {
    if (list.length < 3) continue;
    const counts = new Map<string, number>();
    for (const i of list) {
      const seen = new Set<string>();
      for (let j = i - 1; j >= 0 && t[i]! - t[j]! <= 10000; j--) {
        if (t[j]! === t[i]!) continue;
        const p = occs[j]!.alarmId;
        if (p !== id) seen.add(p);
      }
      for (const p of seen) counts.set(p, (counts.get(p) ?? 0) + 1);
    }
    const preds = new Set([...counts].filter(([, c]) => c / list.length >= 0.7).map(([p]) => p));
    if (preds.size) usualPred.set(id, preds);
  }
  // Chattering: 3+ raises of the same alarm within 60 s.
  const chatter = new Map<number, number>();
  for (const list of byAlarm.values()) {
    let k = 0;
    for (let a = 0; a < list.length; a++) {
      if (k < a) k = a;
      while (k + 1 < list.length && t[list[k + 1]!]! - t[list[a]!]! <= 60000) k++;
      const n = k - a + 1;
      if (n >= 3) for (let x = a; x <= k; x++) chatter.set(list[x]!, Math.max(chatter.get(list[x]!) ?? 0, n));
    }
  }
  // Operator actions: raises of alarms whose trigger is an operator key, and tag-log changes of operator keys.
  const opKeys = new Set((cfg.operatorKeys ?? []).map(normKey).filter(Boolean));
  const opEvents: { t: number; what: string }[] = [];
  occs.forEach((o, i) => {
    const k = trig(o.alarmId);
    if (k && opKeys.has(k)) opEvents.push({ t: t[i]!, what: `alarm ${o.alarmId} (${triggerKeyOf(o.alarmId)})` });
  });
  const tagChanges = new Map<string, { t: number; value: string }[]>();
  {
    const sorted = [...tagLog].sort((a, b) => ms(a.at) - ms(b.at) || a.row - b.row);
    const lastVal = new Map<string, string>();
    for (const s of sorted) {
      const k = normKey(s.tag);
      const prev = lastVal.get(k);
      lastVal.set(k, s.value);
      if (prev === undefined || prev === s.value) continue;
      const l = tagChanges.get(k);
      const ch = { t: ms(s.at), value: s.value };
      if (l) l.push(ch);
      else tagChanges.set(k, [ch]);
      if (opKeys.has(k)) opEvents.push({ t: ch.t, what: `${s.tag} changed to ${s.value}` });
    }
  }
  opEvents.sort((a, b) => a.t - b.t);
  const opTimes = opEvents.map((e) => e.t);
  const unplannedStopStarts = stops.filter((s) => !s.planned).map((s) => ms(s.start));

  // ---- 3. N1..N5, X2 for everything not yet marked
  const stateCount = new Map<string, number>();
  occs.forEach((o) => stateCount.set(`${o.alarmId}|${o.state}`, (stateCount.get(`${o.alarmId}|${o.state}`) ?? 0) + 1));
  for (let i = 0; i < occs.length; i++) {
    if (assigned[i]) continue;
    const o = occs[i]!;
    const ti = t[i]!;
    const outside = o.state !== 'production' && o.state !== 'unknown';
    // N1
    const share = learnedOutside.get(o.alarmId);
    const isExpected = expected.has(o.alarmId) || (share !== undefined && share >= 0.8);
    if (outside && isExpected) {
      const med = medianDur.get(o.alarmId);
      if (med !== undefined && med > 0 && o.durationMs !== undefined && o.durationMs > 3 * med) {
        set(i, 'X2', `X2 unexplained: expected in ${o.state} but lasted ${fmtS(o.durationMs)}, over 3x its median ${fmtS(med)}`);
        continue;
      }
      set(
        i,
        'N1',
        expected.has(o.alarmId)
          ? `N1 expected in ${o.state} (configured)`
          : `N1 expected in ${o.state}: ${Math.round(share! * 100)} % of its raises are outside production`,
      );
      continue;
    }
    // N2: cause in the code, or a usual predecessor, raised <= 10 s before.
    let parent: { j: number; why: string } | undefined;
    const ck = coneKeys(o.alarmId);
    const preds = usualPred.get(o.alarmId);
    for (let j = i - 1; j >= 0 && ti - t[j]! <= 10000; j--) {
      const p = occs[j]!;
      if (p.alarmId === o.alarmId) continue;
      const pk = trig(p.alarmId);
      if (pk && ck.has(pk)) {
        parent = { j, why: `its trigger ${triggerKeyOf(p.alarmId)} is in this alarm's cone` };
        break;
      }
      if (t[j]! < ti && preds?.has(p.alarmId)) {
        parent ??= { j, why: 'it precedes this alarm in >= 70 % of its raises' };
      }
    }
    // Same-ms neighbours sorted after this one: only a code link counts (no order to learn from).
    for (let j = i + 1; !parent && j < occs.length && t[j] === ti; j++) {
      const pk = trig(occs[j]!.alarmId);
      if (occs[j]!.alarmId !== o.alarmId && pk && ck.has(pk)) {
        parent = { j, why: `its trigger ${triggerKeyOf(occs[j]!.alarmId)} is in this alarm's cone (same time)` };
      }
    }
    if (parent) {
      const p = occs[parent.j]!;
      set(i, 'N2', `N2 consequence of ${p.alarmId} "${p.text}" ${fmtS(ti - t[parent.j]!)} earlier: ${parent.why}`, p.id);
      continue;
    }
    // N3: operator action <= 30 s before, outside production.
    if (o.state !== 'production') {
      const hi = lowerBound(opTimes, ti + 1);
      const k = hi - 1;
      if (k >= 0 && ti - opTimes[k]! <= 30000) {
        set(i, 'N3', `N3 operator action ${fmtS(ti - opTimes[k]!)} before: ${opEvents[k]!.what}`);
        continue;
      }
    }
    // N4: info/warning class, cleared < 60 s, did not stop the machine (first-outs are already X1).
    if (isInfoClass(o.alarmClass) && o.durationMs !== undefined && o.durationMs < 60000) {
      set(i, 'N4', `N4 routine ${o.alarmClass} message, cleared after ${fmtS(o.durationMs)}`);
      continue;
    }
    // N5: nuisance — chattering, fleeting, standing. Reported as a to-do, never hidden.
    const ch = chatter.get(i);
    if (ch) {
      set(i, 'N5', `N5 chattering: ${ch} raises in 60 s`);
      continue;
    }
    if (o.durationMs !== undefined && o.durationMs < 2000) {
      set(i, 'N5', `N5 fleeting: active ${fmtS(o.durationMs)}`);
      continue;
    }
    const activeFor = activeMs[i];
    if (activeFor !== undefined && activeFor > 24 * 3600000) {
      set(i, 'N5', `N5 standing: active ${Math.round(activeFor / 3600000)} h${o.clearedAt ? '' : ' (not cleared)'}`);
      continue;
    }
    // X2
    const nearStop = unplannedStopStarts.some((s) => Math.abs(s - ti) <= 5 * 60000);
    const n = stateCount.get(`${o.alarmId}|${o.state}`) ?? 1;
    set(i, 'X2', `X2 unexplained: ${n} raise(s) in ${o.state}, ${nearStop ? 'near a stop but not its first alarm' : 'no stop'}, no rule matched`);
  }

  // ---- labels (by alarmId@raisedAt) override the rule category; the rule's reason is kept.
  const occLabels = input.labels?.occurrence;
  if (occLabels) {
    for (const o of occs) {
      const l = occLabels.get(`${o.alarmId}@${o.raisedAt}`);
      if (!l) continue;
      o.label = l;
      if (l.category !== o.category) {
        o.reason = `Labelled ${l.category} by ${l.byName} (rule: ${o.reason})`;
        o.category = l.category;
      }
    }
  }

  // ---- episodes
  const episodes: Episode[] = [];
  floods.forEach((f, n) => {
    const fo = floodFirst[n]!;
    const ep: Episode = {
      id: `ep_${hash('flood', iso(f.start))}`,
      kind: 'flood',
      start: iso(f.start),
      end: iso(f.end),
      count: f.idx.length,
      firstOutId: occs[fo.i]!.id,
      tieBrokenByCode: fo.tieBrokenByCode,
    };
    episodes.push(ep);
    for (const i of f.idx) occs[i]!.episodeId = ep.id;
  });
  for (const s of stops) {
    const idx = stopWindow.get(s.id)!;
    const fo = stopFirst.get(s.id);
    if (!fo) continue;
    const ep: Episode = {
      id: `ep_${hash('stop', s.id)}`,
      kind: 'stop-window',
      start: iso(ms(s.start) - WINDOW_BEFORE_MS),
      end: iso(ms(s.start) + WINDOW_AFTER_MS),
      count: idx.length,
      firstOutId: occs[fo.i]!.id,
      tieBrokenByCode: fo.tieBrokenByCode,
    };
    episodes.push(ep);
    for (const i of idx) {
      occs[i]!.episodeId = ep.id;
      occs[i]!.stopId = s.id;
    }
  }
  episodes.sort((a, b) => ms(a.start) - ms(b.start) || a.id.localeCompare(b.id));

  // ---- stop cards
  const priors = new Map((input.logbookPriors ?? []).map((p) => [normKey(p.key), p]));
  const rctx: RankContext = { coneFor, triggerKeyOf, tagChanges, priors };
  const stopLabels = input.labels?.stop;
  const raw = stops.map((s) => {
    const fo = stopFirst.get(s.id);
    const window = (stopWindow.get(s.id) ?? []).map((i) => occs[i]!);
    const firstAlarm = fo ? occs[fo.i] : undefined;
    return { s, firstAlarm, window, cands: rawCandidates(s, firstAlarm, window, rctx) };
  });
  const labelled: { candidates: RawCandidate[]; label: NonNullable<ReturnType<NonNullable<typeof stopLabels>['get']>> }[] = [];
  for (const r of raw) {
    const l = stopLabels?.get(r.s.start);
    if (l?.cause) labelled.push({ candidates: r.cands, label: l });
  }
  const occLabelCount = occLabels ? [...occLabels.values()].filter((l) => l.cause).length : 0;
  const ranking = labelled.length
    ? fitWeights(labelled, labelled.length + occLabelCount)
    : { weights: { ...DEFAULT_WEIGHTS }, learned: false, labelsUsed: 0 };
  const cards: StopCard[] = raw.map(({ s, firstAlarm, window, cands }) => {
    const card: StopCard = { stop: s, causes: rank(cands, ranking.weights), window };
    if (firstAlarm) card.firstAlarm = firstAlarm;
    const l = stopLabels?.get(s.start);
    if (l) card.label = l;
    return card;
  });

  const kpis = computeKpis({ occs, t, openAtEnd, from, to, floods, stops, timeline, records: input.records, tagLog, stopList, pairing });
  return { occurrences: occs, episodes, stops: cards, kpis, states: timeline.segments, ranking, pairing };
}

export type { MachineState };
