/** Back-test: documented stop causes (stop list) against the ranked candidates. */
import type { BacktestResult, CauseCandidate, StopCard } from '@technician/api-contract';
import { looselyMatches } from './util.js';

/** A candidate matches a documented cause by case-insensitive inclusion of its label or key, either way. */
export function candidateMatches(cause: string, c: Pick<CauseCandidate, 'key' | 'label'>): boolean {
  return looselyMatches(cause, c.label) || looselyMatches(cause, c.key);
}

/**
 * Only unplanned stops with a documented cause count (a planned stop's "cause" is the plan,
 * e.g. "weekly maintenance", not something the alarms should explain).
 */
export function backtest(stopCards: StopCard[]): BacktestResult {
  let stopsWithCause = 0;
  let top1 = 0;
  let top3 = 0;
  const misses: BacktestResult['misses'] = [];
  for (const card of stopCards) {
    const cause = card.stop.documentedCause?.trim();
    if (!cause || card.stop.planned) continue;
    stopsWithCause++;
    const cands = card.causes.slice(0, 3);
    const hit = cands.findIndex((c) => candidateMatches(cause, c));
    if (hit === 0) top1++;
    if (hit >= 0) top3++;
    else misses.push({ stopId: card.stop.id, documentedCause: cause, candidates: cands.map((c) => c.label || c.key) });
  }
  return {
    stopsWithCause,
    top1,
    top3,
    top3Share: stopsWithCause ? Math.round((top3 / stopsWithCause) * 1000) / 1000 : 0,
    misses,
  };
}
