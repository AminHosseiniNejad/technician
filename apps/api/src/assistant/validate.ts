/**
 * F11 answer check. An answer passes only when
 *  - every sentence that states something cites at least one source ([S1], [S2, S4]),
 *  - every cited source exists, and
 *  - every program identifier in it (`backticked`, and PLC addresses such as %I0.3 or %DB10.DBX2.1) appears
 *    in a source that sentence cites.
 * Questions back to the user, and very short connecting sentences, need no source.
 */
import type { Source } from './tools.js';

export interface Problem {
  sentence: string;
  reason: 'uncited' | 'unknown-source' | 'unknown-identifier';
  detail?: string;
}
export interface CheckResult {
  ok: boolean;
  problems: Problem[];
  /** Source ids the answer cites, in order of first use. */
  cited: string[];
}

const CITE = /\[(S\d+(?:\s*,\s*S\d+)*)\]/g;
const ADDRESS = /%(?:[IQM][BWD]?\d+(?:\.\d+)?|DB\d+(?:\.DB[XBWD]\d+(?:\.\d+)?)?)/gi;
const TICK = /`([^`\n]{1,120})`/g;

const norm = (s: string) => s.toLowerCase().replace(/["'\s]/g, '');

function sentences(answer: string): string[] {
  const out: string[] = [];
  let fence: string[] | null = null;
  for (const line of answer.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      if (fence) {
        // a code block belongs to the sentence before it: checked with that sentence's sources
        if (out.length) out[out.length - 1] += '\n' + fence.join('\n');
        else out.push(fence.join('\n'));
        fence = null;
      } else fence = [];
      continue;
    }
    if (fence) {
      fence.push(line);
      continue;
    }
    const t = line.replace(/^\s*(?:[-*+]|\d+[.)]|#{1,6}|>)\s*/, '').trim();
    if (!t || /^\|?[-:| ]+\|?$/.test(t)) continue;
    if (/^#{1,6}\s/.test(line.trim()) && !CITE.test(t)) continue; // headings
    CITE.lastIndex = 0;
    // split after . ! ? (and after a citation that follows them), keeping citations with their sentence
    const parts = t.split(/(?<=[.!?](?:\s*\[S\d+(?:\s*,\s*S\d+)*\])*)\s+(?=[A-ZÅÄÖ0-9`"(%])/);
    for (const p of parts) if (p.trim()) out.push(p.trim());
  }
  if (fence?.length) out.push(fence.join('\n'));
  return out;
}

export function checkAnswer(answer: string, sources: Source[]): CheckResult {
  const byId = new Map(sources.map((s) => [s.id, s]));
  const problems: Problem[] = [];
  const cited: string[] = [];
  const normText = new Map<string, string>();
  const textOf = (id: string) => {
    let t = normText.get(id);
    if (t === undefined) normText.set(id, (t = norm(byId.get(id)?.text ?? '')));
    return t;
  };
  let lastCites: string[] = [];
  for (const s of sentences(answer)) {
    const ids = [...s.matchAll(CITE)].flatMap((m) => m[1]!.split(/\s*,\s*/));
    for (const id of ids) {
      if (!byId.has(id)) problems.push({ sentence: s, reason: 'unknown-source', detail: id });
      else if (!cited.includes(id)) cited.push(id);
    }
    const isCode = s.includes('\n');
    const plain = s.replace(CITE, '').trim();
    const words = plain.split(/\s+/).filter(Boolean).length;
    // questions back, short connectors and the safety reminder line ("⚠ ...") state no record fact
    const exempt = /\?\s*$/.test(plain) || words < 4 || plain.startsWith('⚠');
    // a table row or a code block without citations of its own uses the sentence before it
    const scope = ids.length ? ids : isCode || /^\|/.test(s) ? lastCites : [];
    if (!scope.length && !exempt) problems.push({ sentence: s, reason: 'uncited' });
    const idents = [...[...plain.matchAll(TICK)].map((m) => m[1]!), ...(plain.match(ADDRESS) ?? [])];
    const valid = scope.filter((id) => byId.has(id));
    for (const ident of new Set(idents)) {
      const n = norm(ident);
      if (!n) continue;
      if (!valid.some((id) => textOf(id).includes(n))) {
        problems.push({ sentence: s, reason: 'unknown-identifier', detail: ident });
      }
    }
    if (ids.length) lastCites = ids;
  }
  return { ok: problems.length === 0, problems, cited };
}

/** The correction the model gets when its answer fails the check. */
export function correction(r: CheckResult): string {
  const lines = r.problems.slice(0, 15).map((p) => {
    const s = p.sentence.length > 160 ? p.sentence.slice(0, 157) + '...' : p.sentence;
    if (p.reason === 'uncited') return `- No source cited: "${s}"`;
    if (p.reason === 'unknown-source') return `- ${p.detail} does not exist: "${s}"`;
    return `- \`${p.detail}\` is not in the sources this sentence cites: "${s}"`;
  });
  return [
    'Your answer failed the source check:',
    ...lines,
    'Rewrite the whole answer. Cite a source on every sentence that states a fact. Write identifiers exactly as they appear in the sources you cite, or look them up with a tool first. Remove anything you cannot support with a source, and say what you could not find.',
  ].join('\n');
}

/** Identifiers in `text` (backticked, PLC addresses) that none of the given sources contain. */
export function unknownIdentifiers(text: string, sourceIds: string[], sources: Source[]): string[] {
  const byId = new Map(sources.map((s) => [s.id, norm(s.text)]));
  const texts = sourceIds.map((id) => byId.get(id)).filter((t): t is string => t !== undefined);
  const idents = new Set([...[...text.matchAll(TICK)].map((m) => m[1]!), ...(text.match(ADDRESS) ?? [])]);
  return [...idents].filter((i) => norm(i) && !texts.some((t) => t.includes(norm(i))));
}
