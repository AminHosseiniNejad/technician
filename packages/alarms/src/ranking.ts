/**
 * "Why did it stop?" ranking of cause candidates for one stop.
 *
 * Candidates: the first alarm itself, the leaves (inputs/commands) of the first alarm's cone, and the
 * other non-nominal alarms in the window (-60 s .. +10 s around the stop start).
 *
 * Features, each 0..1:
 * - firstOut     1 for the first-out alarm (strong).
 * - coneDepth    1 / (1 + depth) for cone leaves: shallower conditions are closer to the alarm.
 * - lastChange   from the tag log, for leaves that are logged: 1 for the last one to change in
 *                [stop - 5 min, stop + 10 s], 0.5 for others that changed in that span.
 * - logbook      min(1, count / 3) of logbook fixes linked to the candidate's key (or its block).
 * - windowOrder  1 - position / n among the window's non-nominal alarms (earlier is better).
 * score = sum(w * f) / sum(w), so 0..1.
 *
 * Learned weights (see fitWeights): once >= 50 labels exist (stop labels with a cause plus occurrence
 * labels with a cause) and >= 10 of them are stop labels, each feature's weight is re-fitted by
 * counting hits: for every labelled stop, take the candidate with the highest value of that feature
 * and count a hit when it matches the labelled cause; weight = (hits + 1) / (stops where the
 * feature was present + 2) (Laplace smoothing). Otherwise the defaults below are used.
 */
import type { AlarmOccurrence, CauseCandidate, Cone, ConeNode, Stop } from '@technician/api-contract';
import { NOMINAL } from '@technician/api-contract';
import type { Feature, LogbookPrior, RankingWeights, StopLabel } from './types.js';
import { looselyMatches, ms, normKey } from './util.js';

export const FEATURES: Feature[] = ['firstOut', 'coneDepth', 'lastChange', 'logbook', 'windowOrder'];

export const DEFAULT_WEIGHTS: Record<Feature, number> = {
  firstOut: 0.3,
  coneDepth: 0.15,
  lastChange: 0.25,
  logbook: 0.2,
  windowOrder: 0.1,
};

export interface RawCandidate {
  key: string;
  label: string;
  features: Record<Feature, number>;
  evidence: CauseCandidate['evidence'];
}

export interface RankContext {
  coneFor: (alarmId: string) => Cone | undefined;
  triggerKeyOf: (alarmId: string) => string | undefined;
  /** normKey(tag) -> sorted changes. */
  tagChanges: Map<string, { t: number; value: string }[]>;
  priors: Map<string, LogbookPrior>;
}

const zero = (): Record<Feature, number> => ({ firstOut: 0, coneDepth: 0, lastChange: 0, logbook: 0, windowOrder: 0 });

function fmtDelta(d: number): string {
  const s = Math.round(d / 100) / 10;
  return s <= 0 ? `${Math.abs(s)} s before the stop` : `${s} s after the stop`;
}

/** Leaves of a cone with their parent node (for the code reference), in cone order. */
export function coneLeaves(cone: Cone): { node: ConeNode; parent?: ConeNode }[] {
  const out: { node: ConeNode; parent?: ConeNode }[] = [];
  const walk = (n: ConeNode, parent?: ConeNode) => {
    if (n.cycle) return;
    if (!n.children.length) {
      out.push({ node: n, parent });
      return;
    }
    for (const c of n.children) walk(c, n);
  };
  walk(cone.root);
  if (!out.length) for (const l of cone.leaves) out.push({ node: { ...l, path: [], writers: [], kind: 'input', children: [], negated: l.negated } as ConeNode });
  return out;
}

export function rawCandidates(stop: Stop, firstAlarm: AlarmOccurrence | undefined, window: AlarmOccurrence[], ctx: RankContext): RawCandidate[] {
  const start = ms(stop.start);
  const byKey = new Map<string, RawCandidate>();
  const add = (c: RawCandidate) => {
    const k = normKey(c.key);
    const prev = byKey.get(k);
    if (!prev) byKey.set(k, c);
    else {
      for (const f of FEATURES) prev.features[f] = Math.max(prev.features[f], c.features[f]);
      prev.evidence.push(...c.evidence);
    }
  };
  const priorFor = (...keys: (string | undefined)[]): LogbookPrior | undefined => {
    for (const k of keys) {
      const p = k ? ctx.priors.get(normKey(k)) : undefined;
      if (p) return p;
    }
    return undefined;
  };
  const priorEvidence = (p: LogbookPrior, what: string) => ({
    text: `Logbook: ${p.count} earlier fix(es) linked to ${what}`,
    ...(p.entryIds[0] ? { logbookEntryId: p.entryIds[0] } : {}),
  });

  const nonNominal = window.filter((o) => !NOMINAL.includes(o.category));
  if (firstAlarm) {
    const f = zero();
    f.firstOut = 1;
    f.windowOrder = 1;
    const evidence: CauseCandidate['evidence'] = [
      {
        text: `First alarm before the stop: ${firstAlarm.alarmId} "${firstAlarm.text}", ${fmtDelta(ms(firstAlarm.raisedAt) - start)} (${firstAlarm.category})`,
        alarmId: firstAlarm.alarmId,
      },
    ];
    const trig = ctx.triggerKeyOf(firstAlarm.alarmId);
    const p = priorFor(trig, firstAlarm.alarmId);
    if (p) {
      f.logbook = Math.min(1, p.count / 3);
      evidence.push(priorEvidence(p, trig ?? `alarm ${firstAlarm.alarmId}`));
    }
    add({ key: firstAlarm.alarmId, label: firstAlarm.text, features: f, evidence });

    const cone = ctx.coneFor(firstAlarm.alarmId);
    if (cone) {
      const leaves = coneLeaves(cone);
      // Last logged input to change before the stop.
      const changed: { key: string; t: number; value: string }[] = [];
      for (const { node } of leaves) {
        const ch = ctx.tagChanges.get(normKey(node.key));
        if (!ch) continue;
        let last: { t: number; value: string } | undefined;
        for (const c of ch) if (c.t >= start - 5 * 60000 && c.t <= start + 10000) last = c;
        if (last) changed.push({ key: normKey(node.key), ...last });
      }
      const latest = changed.reduce<number>((m, c) => Math.max(m, c.t), -Infinity);
      for (const { node, parent } of leaves) {
        const lf = zero();
        lf.coneDepth = 1 / (1 + node.depth);
        const ev: CauseCandidate['evidence'] = [];
        const w = parent?.writers[0];
        ev.push({
          text: `Condition in the cone of alarm ${firstAlarm.alarmId} (depth ${node.depth})${
            parent ? `: read by ${parent.label}${w ? ` in ${w.blockId} network ${w.network}: ${w.text}` : ''}` : ''
          }`,
          ...(w ? { blockId: w.blockId, network: w.network } : {}),
          alarmId: firstAlarm.alarmId,
        });
        const c = changed.find((x) => x.key === normKey(node.key));
        if (c) {
          lf.lastChange = c.t === latest ? 1 : 0.5;
          ev.push({
            text: `${c.t === latest ? 'Last logged input to change' : 'Changed'} before the stop: ${node.label} = ${c.value}, ${fmtDelta(c.t - start)}`,
          });
        }
        const lp = priorFor(node.key, w?.blockId);
        if (lp) {
          lf.logbook = Math.min(1, lp.count / 3);
          ev.push(priorEvidence(lp, node.label));
        }
        add({ key: node.key, label: node.label, features: lf, evidence: ev });
      }
    }
  }
  const others = nonNominal.filter((o) => o !== firstAlarm);
  others.forEach((o, i) => {
    const f = zero();
    f.windowOrder = 1 - (i + 1) / (others.length + 1);
    const evidence: CauseCandidate['evidence'] = [
      { text: `Alarm in the stop window: ${o.alarmId} "${o.text}", ${fmtDelta(ms(o.raisedAt) - start)} (${o.category})`, alarmId: o.alarmId },
    ];
    const trig = ctx.triggerKeyOf(o.alarmId);
    const p = priorFor(trig, o.alarmId);
    if (p) {
      f.logbook = Math.min(1, p.count / 3);
      evidence.push(priorEvidence(p, trig ?? `alarm ${o.alarmId}`));
    }
    add({ key: o.alarmId, label: o.text, features: f, evidence });
  });
  return [...byKey.values()];
}

export function score(c: RawCandidate, weights: Record<Feature, number>): number {
  let num = 0;
  let den = 0;
  for (const f of FEATURES) {
    num += weights[f] * c.features[f];
    den += weights[f];
  }
  return den > 0 ? num / den : 0;
}

export function rank(cands: RawCandidate[], weights: Record<Feature, number>, top = 3): CauseCandidate[] {
  return cands
    .map((c) => ({ c, s: score(c, weights) }))
    .sort((a, b) => b.s - a.s || a.c.key.localeCompare(b.c.key))
    .slice(0, top)
    .map(({ c, s }) => ({ key: c.key, label: c.label, score: Math.round(s * 1000) / 1000, evidence: c.evidence }));
}

/** Re-fit weights by counting hits (see the file comment). */
export function fitWeights(
  labelled: { candidates: RawCandidate[]; label: StopLabel }[],
  totalLabels: number,
): RankingWeights {
  if (totalLabels < 50 || labelled.length < 10) return { weights: { ...DEFAULT_WEIGHTS }, learned: false, labelsUsed: 0 };
  const weights = { ...DEFAULT_WEIGHTS };
  for (const f of FEATURES) {
    let present = 0;
    let hits = 0;
    for (const { candidates, label } of labelled) {
      let best: RawCandidate | undefined;
      for (const c of candidates) if (c.features[f] > 0 && (!best || c.features[f] > best.features[f])) best = c;
      if (!best) continue;
      present++;
      if (looselyMatches(label.cause, best.label) || looselyMatches(label.cause, best.key)) hits++;
    }
    weights[f] = (hits + 1) / (present + 2);
  }
  return { weights, learned: true, labelsUsed: labelled.length };
}
