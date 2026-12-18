/**
 * Text of a stored document for the assistant. Plain text formats are read as they are; PDFs get a basic text
 * extraction (uncompressed or Flate streams, Tj/TJ string operators). Scanned PDFs, PDFs with CID fonts (hex
 * strings) and Office files give no text: the assistant is told so and cannot quote them.
 */
import { unzlibSync } from 'fflate';

const TEXT_TYPES = /^(text\/|application\/(json|xml|csv|x-yaml|yaml))/;
const TEXT_EXT = /\.(txt|md|csv|tsv|json|xml|ya?ml|log|ini|cfg|html?|scl|st|awl|db|udt)$/i;

export interface DocText {
  text: string;
  method: 'text' | 'pdf' | 'none';
  note?: string;
}

export function documentText(bytes: Uint8Array, contentType: string, fileName: string): DocText {
  if (TEXT_TYPES.test(contentType) || TEXT_EXT.test(fileName)) {
    let text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    if (/html?$/i.test(fileName) || contentType.includes('html')) text = stripHtml(text);
    return { text, method: 'text' };
  }
  if (contentType === 'application/pdf' || /\.pdf$/i.test(fileName)) {
    const text = pdfText(bytes);
    return text.trim()
      ? { text, method: 'pdf', note: 'Text extracted from the PDF; layout, tables and pictures are lost.' }
      : { text: '', method: 'none', note: 'No text could be extracted from this PDF (scanned, or fonts without a text map).' };
  }
  return { text: '', method: 'none', note: `The assistant cannot read ${contentType || 'this file type'}.` };
}

function stripHtml(s: string): string {
  return s
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ');
}

const latin1 = new TextDecoder('latin1');

export function pdfText(bytes: Uint8Array): string {
  const raw = latin1.decode(bytes);
  const out: string[] = [];
  const re = /<<([\s\S]*?)>>\s*stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const start = m.index + m[0].length;
    const end = raw.indexOf('endstream', start);
    if (end < 0) break;
    const dict = m[1]!;
    if (/\/Subtype\s*\/Image|\/Type\s*\/XObject/.test(dict) && !/\/Subtype\s*\/Form/.test(dict)) continue;
    let content: string;
    const data = bytes.subarray(start, end);
    if (/\/FlateDecode/.test(dict)) {
      try {
        content = latin1.decode(unzlibSync(trimEol(data)));
      } catch {
        continue;
      }
    } else if (/\/Filter/.test(dict)) continue;
    else content = latin1.decode(data);
    const t = contentText(content);
    if (t.trim()) out.push(t);
    re.lastIndex = end;
  }
  return out.join('\n\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
}

function trimEol(d: Uint8Array): Uint8Array {
  let e = d.length;
  while (e > 0 && (d[e - 1] === 0x0a || d[e - 1] === 0x0d)) e--;
  return d.subarray(0, e);
}

/** Strings shown by Tj, TJ, ' and " in a content stream; line operators become line breaks. */
function contentText(c: string): string {
  if (!/\b(BT|Tj|TJ)\b/.test(c)) return '';
  let out = '';
  const tokens = /\((?:\\.|[^\\)])*\)|\[|\]|T\*|Td|TD|Tm|Tj|TJ|ET|'|"/g;
  let inArray = false;
  let pending = '';
  let t: RegExpExecArray | null;
  while ((t = tokens.exec(c))) {
    const tok = t[0];
    if (tok.startsWith('(')) pending += unescapePdf(tok.slice(1, -1));
    else if (tok === '[') inArray = true;
    else if (tok === ']') inArray = false;
    else if (tok === 'Tj' || tok === 'TJ' || tok === "'" || tok === '"') {
      if (tok === "'" || tok === '"') out += '\n';
      out += pending;
      pending = '';
    } else if (!inArray && (tok === 'T*' || tok === 'Td' || tok === 'TD' || tok === 'Tm' || tok === 'ET')) {
      if (out && !out.endsWith('\n')) out += tok === 'ET' ? '\n' : ' ';
    }
  }
  return out;
}

function unescapePdf(s: string): string {
  return s.replace(/\\([nrtbf()\\]|[0-7]{1,3}|\r?\n)/g, (_, e: string) => {
    switch (e[0]) {
      case 'n':
        return '\n';
      case 'r':
        return '\r';
      case 't':
        return '\t';
      case 'b':
      case 'f':
        return '';
      case '(':
      case ')':
      case '\\':
        return e;
      case '\r':
      case '\n':
        return '';
      default:
        return String.fromCharCode(parseInt(e, 8));
    }
  });
}
