/**
 * Preview parser for TIA Portal watch table exports (SimaticML, SW.WatchAndForceTables.PlcWatchTable).
 * Runs before the upload so the user sees what will be imported. Only names and display formats are
 * read: modify/force columns of the export are ignored on purpose (Technician never writes values).
 * Regex-based (no DOMParser) so it runs in tests and workers alike.
 */
import type { WatchTable } from '@technician/api-contract';
import type { LiveFormat } from './liveValues';

export interface WatchXmlRow {
  /** Operand as written in TIA: "Motor_Run", "DB_Motor".Speed, %I0.0 */
  name: string;
  address?: string;
  displayFormat?: string;
  format: LiveFormat;
  /** Best-effort XrefKey (the server resolves it properly). */
  key?: string;
}

export interface WatchXmlPreview {
  name?: string;
  rows: WatchXmlRow[];
  /** Entries that had a modify or force value in TIA (ignored here). */
  ignoredModify: number;
  /** Not a watch table export. */
  error?: 'not-watch-table' | 'empty';
}

const decode = (s: string) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCharCode(Number(d)))
    .replace(/&amp;/g, '&')
    .trim();

function tagText(xml: string, tag: string): string | undefined {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(xml);
  return m ? decode(m[1]!) : undefined;
}

/** TIA display format -> watch table format. */
export function mapDisplayFormat(f: string | undefined): LiveFormat {
  const s = (f ?? '').toLowerCase();
  if (!s) return 'auto';
  if (s === 'bool' || s.startsWith('bool')) return 'bool';
  if (s.startsWith('hex')) return 'hex';
  if (s.startsWith('bin')) return 'bin';
  if (s.includes('float') || s.includes('real')) return 'real';
  if (s.startsWith('dec')) return 'dec';
  return 'auto';
}

/** Best-effort key of a TIA operand: "Tag" -> tag:Tag, "DB".a.b -> db:DB.a.b, %I0.0 -> addr:%I0.0. */
export function operandToKey(name: string): string | undefined {
  const s = name.trim();
  if (!s) return undefined;
  const db = /^"([^"]+)"\.(.+)$/.exec(s);
  if (db) return `db:${db[1]}.${db[2]!.replace(/"/g, '').replace(/\[[^\]]*\]/g, '')}`;
  const sym = /^"([^"]+)"$/.exec(s);
  if (sym) return `tag:${sym[1]}`;
  if (/^%[IQM]/i.test(s)) return `addr:${s.toUpperCase()}`;
  if (/^[A-Za-z_][\w.]*$/.test(s)) return `tag:${s}`;
  return undefined;
}

export function parseWatchTableXml(xml: string): WatchXmlPreview {
  if (!/PlcWatchTable/.test(xml)) return { rows: [], ignoredModify: 0, error: 'not-watch-table' };
  const head = /<SW\.WatchAndForceTables\.PlcWatchTable\b[\s\S]*?<AttributeList>([\s\S]*?)<\/AttributeList>/.exec(xml);
  const name = head ? tagText(head[1]!, 'Name') : undefined;
  const rows: WatchXmlRow[] = [];
  let ignoredModify = 0;
  const re = /<SW\.WatchAndForceTables\.PlcWatchTableEntry\b[\s\S]*?<\/SW\.WatchAndForceTables\.PlcWatchTableEntry>/g;
  for (const m of xml.matchAll(re)) {
    const e = m[0];
    const opName = tagText(e, 'Name');
    const address = tagText(e, 'Address') || undefined;
    if (!opName && !address) continue;
    const displayFormat = tagText(e, 'DisplayFormat') || undefined;
    if (tagText(e, 'ModifyValue') || tagText(e, 'ForceValue')) ignoredModify++;
    const shown = opName || address!;
    rows.push({ name: shown, address, displayFormat, format: mapDisplayFormat(displayFormat), key: operandToKey(shown) });
  }
  return { name, rows, ignoredModify, ...(rows.length === 0 ? { error: 'empty' as const } : {}) };
}

/** Preview rows -> watch table keys (rows without a key are dropped). */
export function previewKeys(p: WatchXmlPreview): WatchTable['keys'] {
  return p.rows.filter((r) => r.key).map((r) => ({ key: r.key!, label: r.name, format: r.format }));
}
