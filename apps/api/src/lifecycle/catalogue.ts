import type { CatalogueRecord, LifecycleStatus } from '@technician/api-contract';
import { normalizeOrderNumber } from '@technician/program-model';

/**
 * Built-in lifecycle catalogue, shipped with the code. Order numbers are exact values or
 * patterns with '*' (any characters). Nothing here is fetched from a vendor site.
 *
 * Dates come from a third party citing Siemens and are NOT confirmed against SiePortal:
 * every record says so (`confirmed: false`, `source`). A signed feed bundle can replace them.
 */
const S7_300_SOURCE =
  'https://automationtrader.com/en/knowledge/blog/the-end-of-an-era-siemens-simatic-s7-300-reaches-its-final-stage (third party citing Siemens)';
const NO_DATES = 'Technician built-in catalogue: family status only, no dated announcement known. Check in SiePortal.';

const s7300 = (orderNumber: string, description: string): CatalogueRecord => ({
  orderNumber,
  family: 'SIMATIC S7-300',
  description: `${description}. Spare parts to about 2033 (unconfirmed).`,
  status: 'discontinued',
  phaseOutDate: '2023-10-01',
  discontinuedDate: '2025-10-01',
  successor: 'SIMATIC S7-1500',
  source: S7_300_SOURCE,
  confirmed: false,
});

const active = (orderNumber: string, family: string, description: string): CatalogueRecord => ({
  orderNumber,
  family,
  description,
  status: 'active',
  source: NO_DATES,
  confirmed: false,
});

export const BUILT_IN_CATALOGUE: CatalogueRecord[] = [
  s7300('6ES731*', 'S7-300 CPU'),
  s7300('6ES732*', 'S7-300 digital I/O module'),
  s7300('6ES733*', 'S7-300 analog I/O module'),
  s7300('6ES734*', 'S7-300 communication / function module'),
  s7300('6ES735*', 'S7-300 function module'),
  s7300('6ES7307-*', 'S7-300 power supply'),
  s7300('6ES7390-*', 'S7-300 mounting rail'),
  {
    orderNumber: '6ES7153-1*',
    family: 'SIMATIC ET 200M',
    description: 'ET 200M interface module (PROFIBUS). Spare parts to about 2033 (unconfirmed).',
    status: 'discontinued',
    phaseOutDate: '2023-10-01',
    discontinuedDate: '2025-10-01',
    successor: 'SIMATIC ET 200SP',
    source: S7_300_SOURCE,
    confirmed: false,
  },
  {
    orderNumber: '6ES74*',
    family: 'SIMATIC S7-400',
    description: 'S7-400: lifecycle status not in the built-in catalogue. Check the current status in SiePortal.',
    status: 'unknown',
    source: NO_DATES,
    confirmed: false,
  },
  active('6ES751*', 'SIMATIC S7-1500', 'S7-1500 CPU'),
  active('6ES752*', 'SIMATIC S7-1500', 'S7-1500 / ET 200MP I/O module'),
  active('6ES7155-6*', 'SIMATIC ET 200SP', 'ET 200SP interface module'),
  active('6ES713*-6*', 'SIMATIC ET 200SP', 'ET 200SP I/O module'),
  active('6ES7193-6*', 'SIMATIC ET 200SP', 'ET 200SP base unit / server module'),
];

/** Glob match, '*' = any characters, case-insensitive, spaces ignored. */
export function orderNumberMatches(pattern: string, orderNumber: string): boolean {
  const p = normalizeOrderNumber(pattern);
  const o = normalizeOrderNumber(orderNumber);
  if (!p.includes('*') && !p.includes('?')) return p === o;
  const re = new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`);
  return re.test(o);
}

/** Specificity of a pattern: exact beats any pattern; otherwise more fixed characters win. */
function specificity(pattern: string): number {
  const p = normalizeOrderNumber(pattern);
  if (!p.includes('*') && !p.includes('?')) return 10_000;
  return p.replace(/[*?]/g, '').length;
}

/**
 * Most specific record for an order number. `records` in priority order (feed bundle
 * records first): on equal specificity the earlier one wins.
 */
export function findRecord(orderNumber: string | undefined, records: CatalogueRecord[]): CatalogueRecord | undefined {
  if (!orderNumber) return undefined;
  let best: CatalogueRecord | undefined;
  let bestScore = -1;
  for (const r of records) {
    if (!orderNumberMatches(r.orderNumber, orderNumber)) continue;
    const s = specificity(r.orderNumber);
    if (s > bestScore) {
      best = r;
      bestScore = s;
    }
  }
  return best;
}

export const LIFECYCLE_STATUSES: LifecycleStatus[] = ['active', 'phase-out', 'discontinued', 'end-of-support', 'unknown'];
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Validate a catalogue record from a feed bundle. Throws a message for the first problem. */
export function cleanRecord(raw: unknown, i: number): CatalogueRecord {
  const r = raw as Partial<CatalogueRecord> | null;
  const where = `catalogue[${i}]`;
  if (!r || typeof r !== 'object') throw new Error(`${where}: object expected`);
  if (typeof r.orderNumber !== 'string' || !r.orderNumber.trim() || r.orderNumber.length > 60) throw new Error(`${where}: orderNumber is required`);
  if (typeof r.family !== 'string' || !r.family.trim()) throw new Error(`${where}: family is required`);
  if (!LIFECYCLE_STATUSES.includes(r.status as LifecycleStatus)) throw new Error(`${where}: status must be one of ${LIFECYCLE_STATUSES.join(', ')}`);
  if (typeof r.source !== 'string' || !r.source.trim()) throw new Error(`${where}: source is required`);
  if (typeof r.confirmed !== 'boolean') throw new Error(`${where}: confirmed must be true or false`);
  const out: CatalogueRecord = {
    orderNumber: normalizeOrderNumber(r.orderNumber),
    family: r.family.trim().slice(0, 100),
    status: r.status as LifecycleStatus,
    source: r.source.trim().slice(0, 500),
    confirmed: r.confirmed,
  };
  if (typeof r.description === 'string') out.description = r.description.slice(0, 500);
  for (const k of ['phaseOutDate', 'discontinuedDate', 'endOfSupportDate'] as const) {
    const v = r[k];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'string' || !ISO_DATE.test(v)) throw new Error(`${where}: ${k} must be an ISO date (YYYY-MM-DD)`);
    out[k] = v;
  }
  if (typeof r.successor === 'string') out.successor = r.successor.slice(0, 100);
  return out;
}
