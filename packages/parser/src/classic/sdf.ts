import { normalizeAddress, parseBlockRef, type Tag } from '@technician/program-model';
import type { DecodedFile, ParseContext } from '../types.js';

/**
 * STEP 7 Classic symbol table exports.
 *
 * .sdf: one row per line, four double-quoted fields padded with spaces:
 *   "Motor_Start             ","E       0.0 ","BOOL      ","Start button"
 * .asc/.seq: `126,` then fixed-width fields: symbol 24, address 12, data type 10,
 *   comment 80 (24+12+10+80 = 126 is the record length).
 *
 * Rows whose address is a block (FB 10, DB 3, UDT 1, SFC 20, ...) go to
 * ctx.blockSymbols; VAT rows are skipped; data rows become tags.
 */
export function parseSymbolTable(ctx: ParseContext, file: DecodedFile): void {
  const lines = file.text.split(/\r?\n/);
  let rows = 0;
  let unreadable = 0;
  lines.forEach((line, i) => {
    if (!line.trim()) return;
    const fields = splitRow(line);
    if (!fields) {
      unreadable++;
      return;
    }
    rows++;
    addRow(ctx, file, i + 1, fields);
  });
  if (rows === 0 && unreadable > 0) {
    ctx.diag({ severity: 'info', code: 'symbols-format-unknown', message: 'Symbol table format not recognised; no symbols read', file: file.path });
  } else if (unreadable > 0) {
    ctx.diag({ severity: 'warning', code: 'symbols-bad-rows', message: `${unreadable} symbol table rows could not be read`, file: file.path });
  }
}

/** [symbol, address, datatype, comment] or undefined. */
function splitRow(line: string): string[] | undefined {
  if (line.trimStart().startsWith('"')) {
    const fields: string[] = [];
    const re = /"((?:[^"]|"")*)"\s*(?:,|$)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(line))) {
      fields.push(m[1]!.replace(/""/g, '"').trim());
      if (re.lastIndex >= line.length) break;
    }
    return fields.length >= 2 ? fields : undefined;
  }
  const asc = /^\s*126,(.*)$/.exec(line);
  if (asc) {
    const r = asc[1]!;
    return [r.slice(0, 24), r.slice(24, 36), r.slice(36, 46), r.slice(46, 126)].map((f) => f.trim());
  }
  return undefined;
}

function addRow(ctx: ParseContext, file: DecodedFile, line: number, f: string[]): void {
  const [name = '', address = '', datatype = '', comment = ''] = f;
  if (!name || !address) return;
  if (/^VAT\s*\d+$/i.test(address)) return;

  const block = parseBlockRef(address);
  if (block) {
    if (ctx.blockSymbols.has(name)) {
      ctx.diag({ severity: 'warning', code: 'duplicate-symbol', message: `Block symbol "${name}" defined twice`, file: file.path, line });
    }
    ctx.blockSymbols.set(name, block);
    return;
  }

  const tag: Tag = { name, datatype, table: 'Symbols' };
  const norm = normalizeAddress(address);
  if (norm) tag.address = norm;
  else ctx.diag({ severity: 'warning', code: 'bad-address', message: `Symbol "${name}": address "${address}" not understood`, file: file.path, line });
  if (comment) tag.comment = comment;
  ctx.model.tags.push(tag);
}
