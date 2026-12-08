/**
 * Light syntax highlighting for STL and SCL network text, and operand-token placement
 * (every access in network.accesses becomes a tappable token at its raw text on its line).
 */
import type { Access, Language } from '@technician/api-contract';

export type TokClass = 'kw' | 'comment' | 'string' | 'number' | 'symbol' | 'local' | 'address' | 'plain';

export interface Segment {
  text: string;
  cls: TokClass;
  access?: Access;
}

const STL_KW = new Set(
  'A AN O ON X XN = S R FP FN L T LAR1 LAR2 TAR1 TAR2 OPN CALL UC CC JU JC JCN JCB JNB JBI JNBI JO JOS JZ JN JP JM JPZ JMZ JUO JL LOOP BE BEC BEU SET CLR NOT SAVE NOP SLW SRW SLD SRD RLD RRD SSI SSD INC DEC TAK PUSH POP ENT LEAVE AW OW XOW AD OD XOD +I -I *I /I +D -D *D /D MOD +R -R *R /R ==I <>I >I <I >=I <=I ==D <>D >D <D >=D <=D ==R <>R >R <R >=R <=R ITD DTR RND TRUNC CAW CAD INVI INVD NEGI NEGD NEGR ABS SQRT SPS SPB SPBN U UN'.split(' '),
);
const SCL_KW = new Set(
  'IF THEN ELSE ELSIF END_IF CASE OF END_CASE FOR TO BY DO END_FOR WHILE END_WHILE REPEAT UNTIL END_REPEAT RETURN EXIT CONTINUE AND OR XOR NOT MOD TRUE FALSE REGION END_REGION VAR VAR_INPUT VAR_OUTPUT VAR_IN_OUT VAR_TEMP END_VAR BEGIN GOTO'.split(' '),
);

const TOKEN_RE = /("(?:[^"]|"")*")|('(?:[^']|'')*')|(#[A-Za-z_][\w.]*)|(%?\b(?:[IQEAM]|P[IQEA]|DB|DI|L)[XBWD]?\s?\d+(?:\.\d+)?\b)|(\b(?:T#|S5T#|16#|2#|8#)[\w.]+|\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|([A-Za-z_][\w]*)|(\s+)|(.)/g;

export function highlight(text: string, lang: Language): Segment[] {
  const out: Segment[] = [];
  // comments: // to end of line, and (* *) on one line for SCL
  let code = text;
  let comment = '';
  const ci = code.indexOf('//');
  if (ci >= 0 && !insideString(code, ci)) {
    comment = code.slice(ci);
    code = code.slice(0, ci);
  }
  const kw = lang === 'SCL' ? SCL_KW : STL_KW;
  let m: RegExpExecArray | null;
  TOKEN_RE.lastIndex = 0;
  while ((m = TOKEN_RE.exec(code))) {
    const [s, sym, str, local, addr, num, word] = m;
    let cls: TokClass = 'plain';
    if (sym) cls = 'symbol';
    else if (str) cls = 'string';
    else if (local) cls = 'local';
    else if (addr) cls = 'address';
    else if (num) cls = 'number';
    else if (word) cls = kw.has(word.toUpperCase()) && (lang === 'SCL' || word === word.toUpperCase()) ? 'kw' : 'plain';
    push(out, s, cls);
  }
  if (comment) out.push({ text: comment, cls: 'comment' });
  return out;
}

function push(out: Segment[], text: string, cls: TokClass) {
  const last = out[out.length - 1];
  if (last && last.cls === cls && cls === 'plain' && !last.access) last.text += text;
  else out.push({ text, cls });
}

function insideString(s: string, at: number): boolean {
  let q: string | null = null;
  for (let i = 0; i < at; i++) {
    const c = s[i];
    if (q) {
      if (c === q) q = null;
    } else if (c === '"' || c === "'") q = c;
  }
  return q !== null;
}

/** Character ranges of the operand tokens on one line (first unused occurrence per access). */
export function operandRanges(line: string, accesses: Access[]): { start: number; end: number; access: Access }[] {
  const ranges: { start: number; end: number; access: Access }[] = [];
  for (const a of accesses) {
    const raw = a.operand.raw;
    if (!raw) continue;
    let from = 0;
    for (;;) {
      const i = line.indexOf(raw, from);
      if (i < 0) break;
      const end = i + raw.length;
      // whole-token match only (avoid "#Run" inside "#Running")
      const after = line[end];
      const clash = ranges.some((r) => i < r.end && r.start < end);
      if (!clash && !(after && /[\w]/.test(after) && /[\w]$/.test(raw))) {
        ranges.push({ start: i, end, access: a });
        break;
      }
      from = i + 1;
    }
  }
  return ranges.sort((x, y) => x.start - y.start);
}

/** Highlighted segments of one line with operand tokens cut out as their own segments. */
export function lineSegments(line: string, lang: Language, accesses: Access[]): Segment[] {
  const ranges = operandRanges(line, accesses);
  const out: Segment[] = [];
  let pos = 0;
  for (const r of ranges) {
    if (r.start > pos) out.push(...highlight(line.slice(pos, r.start), lang));
    out.push({ text: line.slice(r.start, r.end), cls: 'symbol', access: r.access });
    pos = r.end;
  }
  if (pos < line.length) out.push(...highlight(line.slice(pos), lang));
  return out;
}
