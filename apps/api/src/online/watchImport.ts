import { normalizeAddress, type Operand } from '@technician/program-model';
import type { XrefIndex } from '@technician/xref';
import type { WatchTable } from '@technician/api-contract';

type Format = NonNullable<WatchTable['keys'][number]['format']>;

export interface ImportedWatchTable {
  name?: string;
  entries: { name?: string; address?: string; format: Format }[];
}

const decode = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&')
    .trim();

function tag(xml: string, name: string): string | undefined {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(xml);
  return m ? decode(m[1]!) : undefined;
}

export function formatOf(display?: string): Format {
  const d = (display ?? '').toLowerCase();
  if (!d) return 'auto';
  if (d.startsWith('bool')) return 'bool';
  if (d.startsWith('hex')) return 'hex';
  if (d.startsWith('bin')) return 'bin';
  if (d.includes('float') || d.includes('real')) return 'real';
  if (d.startsWith('dec')) return 'dec';
  return 'auto';
}

/**
 * Lenient reader for a TIA watch table exported as SimaticML (Openness: SW.WatchAndForceTables.PlcWatchTable
 * with PlcWatchTableEntry objects carrying Name, Address and DisplayFormat). Anything else that has
 * `...Entry` elements with Name/Address children is read the same way.
 */
export function parseWatchTableXml(xml: string): ImportedWatchTable {
  const tableName = /<[\w.]*WatchTable(?:\s[^>]*)?>\s*<AttributeList>([\s\S]*?)<\/AttributeList>/i.exec(xml);
  const name = tableName ? tag(tableName[1]!, 'Name') : undefined;
  const entries: ImportedWatchTable['entries'] = [];
  const re = /<([\w.]*Entry)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi;
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    const body = m[2]!;
    const n = tag(body, 'Name');
    const a = tag(body, 'Address');
    if (!n && !a) continue;
    entries.push({ name: n || undefined, address: a || undefined, format: formatOf(tag(body, 'DisplayFormat')) });
  }
  return { name, entries };
}

/** Watch table entry -> xref key via the version's index (symbol first, then the absolute address). */
export function keyForEntry(index: XrefIndex, e: { name?: string; address?: string }): string | undefined {
  const sym = e.name?.trim();
  const symIsAddress = !!sym && !!normalizeAddress(sym.replace(/"/g, ''));
  if (sym && !symIsAddress) {
    const op: Operand = { raw: sym, kind: 'symbol', name: sym.replace(/"/g, '') };
    const k = index.keyFor(op, '');
    if (k && !k.startsWith('block:')) return k;
  }
  const addr = (e.address || (symIsAddress ? sym!.replace(/"/g, '') : undefined))?.trim();
  if (addr) {
    const norm = normalizeAddress(addr);
    if (norm) {
      const k = index.keyFor({ raw: addr, kind: 'address', address: norm }, '');
      if (k) return k;
    }
  }
  return undefined;
}
