import type { AlarmText } from '@technician/program-model';
import type { DecodedFile, ParseContext } from '../types.js';

/**
 * STEP 7 Classic "Export texts" message text files, best effort. The first
 * non-empty row is a header (tab, semicolon or comma separated). Recognised:
 * an id column (ID / number / Nr), an optional block column, and text columns
 * whose header names a language ("Message text (English)",
 * "7(1) English (United States)", "Deutsch") or just "text".
 */
export function parseMessageTexts(ctx: ParseContext, file: DecodedFile): void {
  const lines = file.text.split(/\r?\n/).filter((l) => l.trim());
  const header = lines[0] ?? '';
  const sep = header.includes('\t') ? '\t' : header.includes(';') ? ';' : ',';
  const cols = splitCols(header, sep);
  const idCol = cols.findIndex((c) => /\b(id|number|no|nr|nummer)\b/i.test(c));
  const blockCol = cols.findIndex((c) => /block|baustein/i.test(c));
  const textCols = cols
    .map((c, i) => ({ i, language: languageOf(c) }))
    .filter((c) => c.i !== idCol && c.i !== blockCol && c.language !== undefined);

  if (idCol < 0 || textCols.length === 0) {
    ctx.diag({ severity: 'info', code: 'message-format-unknown', message: 'Message text columns not recognised; no alarm texts read', file: file.path });
    return;
  }
  for (const line of lines.slice(1)) {
    const f = splitCols(line, sep);
    const id = f[idCol];
    if (!id) continue;
    for (const c of textCols) {
      const text = f[c.i];
      if (!text) continue;
      const a: AlarmText = { id, text };
      if (c.language) a.language = c.language;
      if (blockCol >= 0 && f[blockCol]) a.block = f[blockCol];
      ctx.model.alarms.push(a);
    }
  }
}

function splitCols(line: string, sep: string): string[] {
  return line.split(sep).map((c) => c.trim().replace(/^"(.*)"$/, '$1').trim());
}

const LANGS = ['English', 'German', 'Deutsch', 'French', 'Spanish', 'Italian', 'Swedish', 'Svenska', 'Chinese', 'Polish', 'Dutch'];

/** Language named by a header cell; '' for a plain text column; undefined if not a text column. */
function languageOf(cell: string): string | undefined {
  const lang = LANGS.find((l) => new RegExp(`\\b${l}\\b`, 'i').test(cell));
  if (lang) return lang;
  return /text/i.test(cell) ? '' : undefined;
}
