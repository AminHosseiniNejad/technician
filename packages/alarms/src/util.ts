/** Small pure helpers: hashing, key normalisation, text decoding, CSV, matching. */

/** Stable 53-bit string hash (cyrb53), hex. Used for deterministic ids. */
export function hash(...parts: (string | number | undefined)[]): string {
  const str = parts.map((p) => (p === undefined ? '' : String(p))).join('␟');
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const n = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return n.toString(16).padStart(14, '0');
}

/** Normalise an XrefKey or tag-log name for comparison: "tag:\"Line_Run\"" -> "line_run". */
export function normKey(key: string | undefined): string {
  if (!key) return '';
  return key
    .trim()
    .replace(/^(tag|block|db|addr):/i, '')
    .replace(/["']/g, '')
    .toLowerCase();
}

/** Text for loose matching: lower case, underscores/dashes as spaces, collapsed whitespace. */
export function normText(s: string | undefined): string {
  return normKey(s).replace(/[_\-–—]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Case-insensitive inclusion either way (min length 3 for the included part). */
export function looselyMatches(a: string | undefined, b: string | undefined): boolean {
  const x = normText(a);
  const y = normText(b);
  if (!x || !y) return false;
  if (x.length >= 3 && y.includes(x)) return true;
  if (y.length >= 3 && x.includes(y)) return true;
  return false;
}

// ---------------------------------------------------------------- decoding

/** Decode file bytes: UTF-8 / UTF-16 (BOM or sniffed), else Windows-1252. */
export function decodeBytes(input: Uint8Array | ArrayBuffer | string): { text: string; encoding: string } {
  if (typeof input === 'string') return { text: input.replace(/^﻿/, ''), encoding: 'string' };
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'utf-8-bom' };
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'utf-16le' };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: decodeUtf16be(bytes.subarray(2)), encoding: 'utf-16be' };
  }
  // UTF-16 without BOM: many zero bytes at odd (LE) or even (BE) positions.
  const sample = Math.min(bytes.length, 2000);
  let zeroOdd = 0;
  let zeroEven = 0;
  for (let i = 0; i < sample; i++) {
    if (bytes[i] === 0) {
      if (i % 2) zeroOdd++;
      else zeroEven++;
    }
  }
  if (sample >= 4 && zeroOdd > sample / 4 && zeroEven < sample / 20) {
    return { text: new TextDecoder('utf-16le').decode(bytes), encoding: 'utf-16le' };
  }
  if (sample >= 4 && zeroEven > sample / 4 && zeroOdd < sample / 20) {
    return { text: decodeUtf16be(bytes), encoding: 'utf-16be' };
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'utf-8' };
  } catch {
    return { text: decodeWindows1252(bytes), encoding: 'windows-1252' };
  }
}

function decodeUtf16be(bytes: Uint8Array): string {
  const swapped = new Uint8Array(bytes.length - (bytes.length % 2));
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    swapped[i] = bytes[i + 1]!;
    swapped[i + 1] = bytes[i]!;
  }
  return new TextDecoder('utf-16le').decode(swapped);
}

/** 0x80..0x9F of Windows-1252; the rest equals Latin-1. Hand-rolled so small-ICU builds work too. */
const CP1252_HIGH = [
  0x20ac, 0xfffd, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0xfffd,
  0x017d, 0xfffd, 0xfffd, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a,
  0x0153, 0xfffd, 0x017e, 0x0178,
];

export function decodeWindows1252(bytes: Uint8Array): string {
  let out = '';
  const chunk: number[] = [];
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    chunk.push(b >= 0x80 && b <= 0x9f ? CP1252_HIGH[b - 0x80]! : b);
    if (chunk.length >= 8192) {
      out += String.fromCharCode(...chunk);
      chunk.length = 0;
    }
  }
  return out + String.fromCharCode(...chunk);
}

/** Encode text as Windows-1252 (for fixtures and tests); unmappable characters become '?'. */
export function encodeWindows1252(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80 || (c >= 0xa0 && c <= 0xff)) out[i] = c;
    else {
      const idx = CP1252_HIGH.indexOf(c);
      out[i] = idx >= 0 ? 0x80 + idx : 0x3f;
    }
  }
  return out;
}

// ---------------------------------------------------------------- CSV

/** Detect the separator from the first non-empty line: ';', ',' or tab (outside quotes). */
export function detectSeparator(text: string): string {
  const line = text.split(/\r?\n/).find((l) => l.trim() && !/^sep=/i.test(l.trim())) ?? '';
  const counts: Record<string, number> = { ';': 0, ',': 0, '\t': 0 };
  let inQ = false;
  for (const ch of line) {
    if (ch === '"') inQ = !inQ;
    else if (!inQ && ch in counts) counts[ch]!++;
  }
  let best = ';';
  for (const sep of [';', '\t', ',']) if (counts[sep]! > counts[best]!) best = sep;
  return best;
}

/** Parse CSV text (quotes, doubled quotes, CRLF). Skips an Excel "sep=" line and empty lines. Cells are trimmed. */
export function parseCsv(text: string, sep?: string): string[][] {
  let body = text.replace(/^﻿/, '');
  const sepLine = /^sep=(.)\s*\r?\n/i.exec(body);
  if (sepLine) {
    sep = sepLine[1];
    body = body.slice(sepLine[0].length);
  }
  const s = sep ?? detectSeparator(body);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQ = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (inQ) {
      if (ch === '"') {
        if (body[i + 1] === '"') {
          cell += '"';
          i++;
        } else inQ = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"') inQ = true;
    else if (ch === s) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && body[i + 1] === '\n') i++;
      row.push(cell.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  row.push(cell.trim());
  if (row.some((c) => c !== '')) rows.push(row);
  return rows;
}

/** Find a column by a list of case-insensitive header names (exact first, then prefix). */
export function findColumn(header: string[], names: string[]): number {
  const h = header.map((x) => x.trim().toLowerCase());
  for (const n of names) {
    const i = h.indexOf(n.toLowerCase());
    if (i >= 0) return i;
  }
  for (const n of names) {
    const i = h.findIndex((x) => x.startsWith(n.toLowerCase()));
    if (i >= 0) return i;
  }
  return -1;
}

export function median(values: number[]): number | undefined {
  if (!values.length) return undefined;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Numeric-aware comparison for alarm ids ("2" < "10"). */
export function compareIds(a: string, b: string): number {
  return a.localeCompare(b, 'en', { numeric: true });
}

export const iso = (ms: number): string => new Date(ms).toISOString();
export const ms = (isoString: string): number => Date.parse(isoString);
