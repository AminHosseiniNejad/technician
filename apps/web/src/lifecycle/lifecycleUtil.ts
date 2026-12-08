/** Pure helpers for the lifecycle views: counting, sorting, filtering, advisory grouping. */
import type { AdvisoryHit, AdvisoryMatch, InstalledItem, LifecycleStatus } from '@technician/api-contract';

/** Most severe first. 'unknown' sorts last: it is a gap in the data, not a known risk. */
export const STATUS_ORDER: LifecycleStatus[] = ['end-of-support', 'discontinued', 'phase-out', 'active', 'unknown'];

/**
 * Where to send "Boka en migreringsanalys". One constant on purpose: replace with the real
 * address / booking link before release.
 */
export const MIGRATION_CTA_MAILTO = 'mailto:migrering@example.com?subject=Migreringsanalys';

export function severity(s: LifecycleStatus): number {
  const i = STATUS_ORDER.indexOf(s);
  return i < 0 ? STATUS_ORDER.length : i;
}

/** No longer sold or supported: worth a migration analysis. */
export function isObsolete(s: LifecycleStatus): boolean {
  return s === 'phase-out' || s === 'discontinued' || s === 'end-of-support';
}

export function emptyCounts(): Record<LifecycleStatus, number> {
  return { active: 0, 'phase-out': 0, discontinued: 0, 'end-of-support': 0, unknown: 0 };
}

export function countByStatus(items: Pick<InstalledItem, 'status'>[]): Record<LifecycleStatus, number> {
  const c = emptyCounts();
  for (const i of items) c[i.status in c ? i.status : 'unknown']++;
  return c;
}

/** An affected / possibly-affected hit nobody has reviewed yet. */
export function isOpenHit(h: AdvisoryHit): boolean {
  return (h.match === 'affected' || h.match === 'possibly-affected') && !h.review;
}

export function openAdvisoryItems(items: InstalledItem[]): number {
  return items.filter((i) => i.advisories.some(isOpenHit)).length;
}

const MATCH_ORDER: AdvisoryMatch[] = ['affected', 'possibly-affected', 'review'];
export const matchRank = (m: AdvisoryMatch) => MATCH_ORDER.indexOf(m);

/** Severity, then open advisories, then machine and position. */
export function sortItems(items: InstalledItem[]): InstalledItem[] {
  return [...items].sort(
    (a, b) =>
      severity(a.status) - severity(b.status) ||
      Number(b.advisories.some(isOpenHit)) - Number(a.advisories.some(isOpenHit)) ||
      a.machineName.localeCompare(b.machineName) ||
      (a.station ?? '').localeCompare(b.station ?? '') ||
      (a.rack ?? 0) - (b.rack ?? 0) ||
      (a.slot ?? 0) - (b.slot ?? 0),
  );
}

export interface LifecycleFilter {
  status?: LifecycleStatus | 'obsolete' | '';
  machineId?: string;
  type?: string;
  /** Only items with at least one advisory hit. */
  advisoriesOnly?: boolean;
  q?: string;
}

export function filterItems(items: InstalledItem[], f: LifecycleFilter): InstalledItem[] {
  const q = f.q?.trim().toLowerCase();
  return items.filter(
    (i) =>
      (!f.status || (f.status === 'obsolete' ? isObsolete(i.status) : i.status === f.status)) &&
      (!f.machineId || i.machineId === f.machineId) &&
      (!f.type || i.type === f.type) &&
      (!f.advisoriesOnly || i.advisories.length > 0) &&
      (!q || [i.name, i.orderNumber, i.firmware, i.station, i.machineName, i.record?.family].some((x) => x?.toLowerCase().includes(q))),
  );
}

/** Distinct machines of the items, for the filter select. */
export function machinesOf(items: InstalledItem[]): { id: string; name: string }[] {
  const m = new Map<string, string>();
  for (const i of items) m.set(i.machineId, i.machineName);
  return [...m].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
}

export interface AdvisoryGroup {
  id: string;
  title: string;
  cvss?: number;
  published?: string;
  url?: string;
  hits: { item: InstalledItem; hit: AdvisoryHit }[];
}

/** One entry per advisory id, highest CVSS first; hits ordered by match quality. */
export function groupAdvisories(items: InstalledItem[]): AdvisoryGroup[] {
  const byId = new Map<string, AdvisoryGroup>();
  for (const item of items)
    for (const hit of item.advisories) {
      let g = byId.get(hit.id);
      if (!g) {
        g = { id: hit.id, title: hit.title, cvss: hit.cvss, published: hit.published, url: hit.url, hits: [] };
        byId.set(hit.id, g);
      }
      g.hits.push({ item, hit });
    }
  for (const g of byId.values()) g.hits.sort((a, b) => matchRank(a.hit.match) - matchRank(b.hit.match) || a.item.machineName.localeCompare(b.item.machineName));
  return [...byId.values()].sort((a, b) => (b.cvss ?? -1) - (a.cvss ?? -1) || a.id.localeCompare(b.id));
}

/** CVSS v3 qualitative rating. */
export function cvssRating(score: number | undefined): 'none' | 'low' | 'medium' | 'high' | 'critical' | undefined {
  if (score === undefined) return undefined;
  if (score === 0) return 'none';
  if (score < 4) return 'low';
  if (score < 7) return 'medium';
  if (score < 9) return 'high';
  return 'critical';
}
