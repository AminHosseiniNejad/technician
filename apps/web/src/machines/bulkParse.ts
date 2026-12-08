/**
 * Parses pasted rows for "Skapa flera maskiner": name;serial;site;line.
 * Separator: semicolon, tab or comma (detected per row, in that order of preference).
 * A header row is optional (recognised by its words). Cells are trimmed; quotes are removed.
 */
import type { BulkMachineRow } from '@technician/api-contract';

export interface BulkParseError {
  /** 1-based line number in the pasted text. */
  line: number;
  reason: 'no-serial' | 'no-name' | 'duplicate-serial';
  text: string;
}

export interface BulkParseResult {
  rows: BulkMachineRow[];
  errors: BulkParseError[];
}

const HEADER_WORDS = /^(name|namn|maskin|machine)$/i;
const SERIAL_WORDS = /^(serial|serienummer|serienr|serie|sn)$/i;

export function splitRow(line: string): string[] {
  const sep = line.includes(';') ? ';' : line.includes('\t') ? '\t' : ',';
  return line.split(sep).map((c) => c.trim().replace(/^"(.*)"$/, '$1').trim());
}

export function parseBulkRows(text: string): BulkParseResult {
  const rows: BulkMachineRow[] = [];
  const errors: BulkParseError[] = [];
  const seen = new Set<string>();
  const lines = text.split(/\r?\n/);
  lines.forEach((raw, i) => {
    if (!raw.trim()) return;
    const cells = splitRow(raw);
    if (rows.length === 0 && errors.length === 0 && HEADER_WORDS.test(cells[0] ?? '') && SERIAL_WORDS.test(cells[1] ?? '')) return;
    const [name = '', serial = '', site = '', line = ''] = cells;
    if (!serial) return void errors.push({ line: i + 1, reason: 'no-serial', text: raw });
    if (!name) return void errors.push({ line: i + 1, reason: 'no-name', text: raw });
    const key = serial.toLowerCase();
    if (seen.has(key)) return void errors.push({ line: i + 1, reason: 'duplicate-serial', text: raw });
    seen.add(key);
    const row: BulkMachineRow = { name, serial };
    if (site) row.site = site;
    if (line) row.line = line;
    rows.push(row);
  });
  return { rows, errors };
}
