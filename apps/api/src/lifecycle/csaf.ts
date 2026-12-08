import type { AdvisoryHit, AdvisoryMatch } from '@technician/api-contract';
import { orderNumberMatches } from './catalogue.js';

/**
 * Offline matching of CSAF 2.0 advisories (as published by vendor PSIRTs) against installed hardware.
 *
 * Conservative by design: a match that cannot be decided from the data is reported as
 * 'possibly-affected' or 'review', never dropped. Only a firmware that is clearly outside a
 * machine-readable affected range drops a product.
 *
 *  affected           model number matches and the firmware is inside the affected range
 *                     (or the product is "all versions")
 *  possibly-affected  model number matches; firmware unknown or the range is not machine-readable
 *  review             no model number to compare; the product family / name matches
 */

export interface HardwareForMatch {
  orderNumber?: string;
  firmware?: string;
  name: string;
  /** HardwareType: 'cpu', 'io', ... */
  type: string;
  /** Catalogue family, e.g. "SIMATIC S7-1500". */
  family?: string;
}

// ---------------------------------------------------------------- versions

/** "V2.9.4" -> [2, 9, 4]; undefined when there is no number. */
export function parseVersion(v: string | undefined): number[] | undefined {
  if (!v) return undefined;
  const m = /(\d+(?:\.\d+)*)/.exec(v);
  return m ? m[1]!.split('.').map(Number) : undefined;
}

/** Numeric compare: V2.9.4 < V3.1, V3.1 = V3.1.0. */
export function compareVersions(a: string | number[], b: string | number[]): number {
  const x = typeof a === 'string' ? (parseVersion(a) ?? []) : a;
  const y = typeof b === 'string' ? (parseVersion(b) ?? []) : b;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

type Op = '<' | '<=' | '>' | '>=' | '=';
export type Range = { all: true } | { all?: false; bounds: { op: Op; v: string }[] } | { unreadable: true; text: string };

/**
 * Version constraint in a product name or product_version branch:
 * "vers:intdot/<3.1", "vers:all/*", "< V3.1", ">= V2.0 < V3.1", "All versions", "All versions < V3.1".
 * Returns undefined when there is no constraint at all, unreadable when it is ambiguous
 * (several upper bounds, "only", "and later" without a number...).
 */
export function parseRange(text: string | undefined): Range | undefined {
  if (!text) return undefined;
  const vers = /vers:[a-z]+\/(\S+)/i.exec(text);
  const bounds: { op: Op; v: string }[] = [];
  if (vers) {
    const spec = vers[1]!;
    if (spec === '*') return { all: true };
    for (const part of spec.split('|')) {
      const m = /^(<=|>=|<|>|=)?v?(\d+(?:\.\d+)*)$/i.exec(part.trim());
      if (!m) return { unreadable: true, text };
      bounds.push({ op: (m[1] as Op) ?? '=', v: m[2]! });
    }
  } else {
    const re = /(<=|>=|<|>|=)\s*V?\s*(\d+(?:\.\d+)*)/gi;
    for (let m = re.exec(text); m; m = re.exec(text)) bounds.push({ op: m[1] as Op, v: m[2]! });
    if (!bounds.length) {
      if (/\ball versions\b/i.test(text)) return { all: true };
      if (/\bV\d+(?:\.\d+)*\b/.test(text) && /\b(versions?|only|prior|before|later|until)\b/i.test(text)) return { unreadable: true, text };
      return undefined;
    }
  }
  const uppers = bounds.filter((b) => b.op === '<' || b.op === '<=').length;
  const lowers = bounds.filter((b) => b.op === '>' || b.op === '>=').length;
  const eqs = bounds.filter((b) => b.op === '=').length;
  if (uppers > 1 || lowers > 1 || (eqs && bounds.length > 1)) return { unreadable: true, text };
  return { bounds };
}

export function inRange(firmware: string, r: Range): boolean | undefined {
  if ('unreadable' in r) return undefined;
  if (r.all) return true;
  const fw = parseVersion(firmware);
  if (!fw) return undefined;
  return r.bounds.every((b) => {
    const c = compareVersions(fw, b.v);
    return b.op === '<' ? c < 0 : b.op === '<=' ? c <= 0 : b.op === '>' ? c > 0 : b.op === '>=' ? c >= 0 : c === 0;
  });
}

const describeRange = (r: Range) => ('unreadable' in r ? `"${r.text}"` : r.all ? 'all versions' : r.bounds.map((b) => `${b.op} V${b.v}`).join(' '));

// ---------------------------------------------------------------- CSAF walk

interface CsafProduct {
  id: string;
  /** Full name including branch names, e.g. "Siemens SIMATIC S7-1500 CPU 1515-2 PN vers:intdot/<3.1". */
  name: string;
  modelNumbers: string[];
  /** Version constraint from the product name or a product_version(_range) branch. */
  range?: Range;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : undefined);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

function productTree(doc: Json): Map<string, CsafProduct> {
  const out = new Map<string, CsafProduct>();
  const add = (p: Json | undefined, path: string[], rangeText?: string) => {
    if (!p) return;
    const id = str(p.product_id);
    if (!id) return;
    const pname = str(p.name) ?? '';
    const helper = obj(p.product_identification_helper);
    const models = arr(helper?.model_numbers).filter((x): x is string => typeof x === 'string');
    const name = [...path, pname].filter(Boolean).join(' ');
    const range = parseRange(pname) ?? parseRange(rangeText);
    const prev = out.get(id);
    out.set(id, { id, name: prev?.name ?? name, modelNumbers: [...new Set([...(prev?.modelNumbers ?? []), ...models])], range: prev?.range ?? range });
  };
  const walk = (branches: unknown[], path: string[], rangeText?: string) => {
    for (const b of branches) {
      const br = obj(b);
      if (!br) continue;
      const cat = str(br.category) ?? '';
      const bname = str(br.name) ?? '';
      const isVersion = cat === 'product_version' || cat === 'product_version_range';
      const nextRange = isVersion ? bname : rangeText;
      const nextPath = isVersion ? path : [...path, bname];
      add(obj(br.product), nextPath, nextRange);
      walk(arr(br.branches), nextPath, nextRange);
    }
  };
  const tree = obj(doc.product_tree);
  if (!tree) return out;
  walk(arr(tree.branches), []);
  for (const p of arr(tree.full_product_names)) add(obj(p), []);
  // Relationships define combined products ("X installed on Y"); treat them by their name only.
  for (const rel of arr(tree.relationships)) add(obj(obj(rel)?.full_product_name), []);
  return out;
}

interface AdvisoryInfo {
  id: string;
  title: string;
  cvss?: number;
  published?: string;
  url?: string;
  products: Map<string, CsafProduct>;
  /** Products that are affected (or under investigation) in at least one vulnerability. */
  affected: Set<string>;
  /** product id -> fixing firmware from remediations / fixed products. */
  fixedIn: Map<string, string>;
}

const FIX_RE = /\b(?:update|upgrade)\s+to\s+V?\s*(\d+(?:\.\d+)*)/i;

export function readAdvisory(raw: unknown): AdvisoryInfo | undefined {
  const doc = obj(raw);
  const meta = obj(doc?.document);
  const tracking = obj(meta?.tracking);
  const id = str(tracking?.id);
  if (!doc || !meta || !id) return undefined;
  const refs = arr(meta.references).map(obj).filter(Boolean) as Json[];
  const url = str(refs.find((r) => r.category === 'self')?.url) ?? str(refs[0]?.url);
  const products = productTree(doc);
  const affected = new Set<string>();
  const fixedIn = new Map<string, string>();
  let cvss: number | undefined;
  let anyStatus = false;
  for (const v of arr(doc.vulnerabilities).map(obj)) {
    if (!v) continue;
    const st = obj(v.product_status);
    for (const k of ['known_affected', 'first_affected', 'last_affected', 'under_investigation']) {
      for (const p of arr(st?.[k])) {
        if (typeof p === 'string') {
          affected.add(p);
          anyStatus = true;
        }
      }
    }
    for (const k of ['fixed', 'first_fixed', 'known_not_affected']) if (arr(st?.[k]).length) anyStatus = true;
    for (const r of arr(v.remediations).map(obj)) {
      const m = FIX_RE.exec(str(r?.details) ?? '');
      if (!m) continue;
      for (const p of arr(r?.product_ids)) if (typeof p === 'string' && !fixedIn.has(p)) fixedIn.set(p, `V${m[1]}`);
    }
    for (const s of arr(v.scores).map(obj)) {
      const score = obj(s?.cvss_v3)?.baseScore;
      if (typeof score === 'number' && (cvss === undefined || score > cvss)) cvss = score;
    }
  }
  // Without any product status, every product in the tree is a candidate (conservative).
  if (!anyStatus) for (const p of products.keys()) affected.add(p);
  return {
    id,
    title: str(meta.title) ?? id,
    cvss,
    published: str(tracking?.initial_release_date) ?? str(tracking?.current_release_date),
    url,
    products,
    affected,
    fixedIn,
  };
}

const RANK: Record<AdvisoryMatch, number> = { affected: 3, 'possibly-affected': 2, review: 1 };
const squash = (s: string) => s.toLowerCase().replace(/^simatic\s+/, '').replace(/[\s_]+/g, '');

/** "SIMATIC S7-1500" -> "s7-1500"; "SIMATIC ET 200SP" -> "et200sp". */
function familyKeys(item: HardwareForMatch): string[] {
  const keys = new Set<string>();
  if (item.family) keys.add(squash(item.family));
  return [...keys].filter((k) => k.length >= 4);
}

function matchProduct(item: HardwareForMatch, p: CsafProduct, fixedIn: string | undefined): { match: AdvisoryMatch; reason: string } | undefined {
  // A range from the name wins; otherwise "Update to Vx" implies "< Vx".
  const range: Range | undefined = p.range ?? (fixedIn ? { bounds: [{ op: '<', v: fixedIn.replace(/^V/i, '') }] } : undefined);
  const rangeNote = range ? describeRange(range) : 'no version range';

  if (p.modelNumbers.length) {
    if (!item.orderNumber) return undefined;
    const model = p.modelNumbers.find((m) => orderNumberMatches(m, item.orderNumber!));
    if (!model) return undefined;
    if (!range) return { match: 'possibly-affected', reason: `model number ${model}; the advisory gives no machine-readable version range` };
    if (!item.firmware) return { match: 'possibly-affected', reason: `model number ${model}; firmware unknown (affected: ${rangeNote})` };
    const inside = inRange(item.firmware, range);
    if (inside === undefined) return { match: 'possibly-affected', reason: `model number ${model}; firmware ${item.firmware} vs ${rangeNote} not comparable` };
    if (!inside) return undefined;
    return { match: 'affected', reason: `model number ${model} and firmware ${item.firmware} ${'all' in range && range.all ? 'in all versions' : `in ${rangeNote}`}` };
  }

  // No model numbers: compare names only (family). A "CPU" product does not apply to I/O modules.
  const name = squash(p.name);
  const family = familyKeys(item).find((k) => name.includes(k));
  if (!family) return undefined;
  if (/\bcpu/i.test(p.name) && item.type !== 'cpu') return undefined;
  if (range && item.firmware && inRange(item.firmware, range) === false) return undefined;
  const fw = item.firmware ? `firmware ${item.firmware}` : 'firmware unknown';
  return { match: 'review', reason: `product name "${p.name}" names the family ${item.family}; ${fw}, affected: ${rangeNote}` };
}

/** All advisories that may concern one hardware item, best match per advisory. */
export function matchAdvisories(item: HardwareForMatch, advisories: AdvisoryInfo[]): AdvisoryHit[] {
  const hits: AdvisoryHit[] = [];
  for (const a of advisories) {
    let best: { match: AdvisoryMatch; reason: string; fixedIn?: string } | undefined;
    for (const pid of a.affected) {
      const p = a.products.get(pid) ?? { id: pid, name: pid, modelNumbers: [] };
      const fixedIn = a.fixedIn.get(pid);
      const m = matchProduct(item, p, fixedIn);
      if (m && (!best || RANK[m.match] > RANK[best.match])) best = { ...m, fixedIn };
    }
    if (!best) continue;
    const hit: AdvisoryHit = { id: a.id, title: a.title, match: best.match, reason: best.reason };
    if (a.cvss !== undefined) hit.cvss = a.cvss;
    if (a.published) hit.published = a.published;
    if (a.url) hit.url = a.url;
    if (best.fixedIn) hit.fixedIn = best.fixedIn;
    hits.push(hit);
  }
  return hits.sort((x, y) => RANK[y.match] - RANK[x.match] || (y.cvss ?? 0) - (x.cvss ?? 0) || x.id.localeCompare(y.id));
}

export type { AdvisoryInfo };
