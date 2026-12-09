/** Alarm analysis display helpers: categories, the "hide nominal" filter and counts. Pure. */
import type { AlarmCategory, AlarmOccurrence, MachineState } from '@technician/api-contract';

export const CATEGORIES: readonly AlarmCategory[] = ['N1', 'N2', 'N3', 'N4', 'N5', 'X1', 'X2'];
/** Folded away by default (N5 nuisance stays visible: it needs fixing). Same as NOMINAL in the contract. */
export const NOMINAL_CATS: readonly AlarmCategory[] = ['N1', 'N2', 'N3', 'N4'];
export const MACHINE_STATES: readonly MachineState[] = ['production', 'setup', 'maintenance', 'stopped', 'manual', 'unknown'];

export const isNominal = (c: AlarmCategory) => NOMINAL_CATS.includes(c);

export interface OccurrenceFilter {
  hideNominal?: boolean;
  /** Only these categories (empty or undefined: all). */
  categories?: readonly AlarmCategory[];
  /** ISO range; an occurrence is in range when it is active at any time inside it. */
  from?: string;
  to?: string;
  alarmId?: string;
}

const ms = (iso: string) => new Date(iso).getTime();

/** Active inside [from, to): raised before `to` and not cleared before `from`. */
export function inRange(o: Pick<AlarmOccurrence, 'raisedAt' | 'clearedAt'>, from?: string, to?: string): boolean {
  const r = ms(o.raisedAt);
  if (to && r >= ms(to)) return false;
  if (from) {
    const end = o.clearedAt ? ms(o.clearedAt) : Infinity;
    if (end < ms(from) && r < ms(from)) return false;
  }
  return true;
}

/**
 * The filter of the occurrences route and the timeline: returns the shown rows, the number
 * of rows the "hide nominal" switch folded away (nothing is removed from history) and the
 * count before that switch.
 */
export function filterOccurrences<T extends Pick<AlarmOccurrence, 'raisedAt' | 'clearedAt' | 'category' | 'alarmId'>>(
  items: readonly T[],
  f: OccurrenceFilter,
): { items: T[]; hidden: number; total: number } {
  const cats = f.categories?.length ? new Set(f.categories) : undefined;
  const base = items.filter((o) => inRange(o, f.from, f.to) && (!f.alarmId || o.alarmId === f.alarmId) && (!cats || cats.has(o.category)));
  const shown = f.hideNominal ? base.filter((o) => !isNominal(o.category)) : base;
  return { items: shown, hidden: base.length - shown.length, total: base.length };
}

/** Count per category (every category present, zero included). */
export function countByCategory(items: readonly Pick<AlarmOccurrence, 'category'>[]): Record<AlarmCategory, number> {
  const out = Object.fromEntries(CATEGORIES.map((c) => [c, 0])) as Record<AlarmCategory, number>;
  for (const o of items) out[o.category]++;
  return out;
}

/** Duration as "1 h 5 min", "3 min 20 s", "45 s". */
export function formatDuration(msValue: number | undefined): string {
  if (msValue === undefined || !Number.isFinite(msValue)) return '–';
  const s = Math.round(msValue / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

/** Score 0..1 as a whole percent. */
export const pct = (x: number) => `${Math.round(x * 100)} %`;
