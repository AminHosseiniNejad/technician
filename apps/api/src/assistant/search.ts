/**
 * Ranked text search for the assistant's retrieval tools (logbook, documents, signal catalog): BM25 over words,
 * a regex mode, and "similar to this one" by TF-IDF cosine. Runs in the API process, so nothing is sent anywhere to
 * be embedded; the trade-off is that it matches words, not meaning. The ontology (ontology.ts) adds the meaning
 * for machine terms.
 */

const STOP = new Set(
  'the a an and or of to in on at for is are was were be by with from it this that as not no och att det som en ett i på av för med till är var har inte om den de vid från'.split(' '),
);

/** Lower-case words; identifiers are split at _ . : and camelCase so `Pump_Start` matches "pump start". */
export function words(text: string): string[] {
  return text
    .replace(/([a-zåäö])([A-ZÅÄÖ])/g, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 1 && !STOP.has(w));
}

/** Light stemming that is good enough for Swedish and English plurals and definite forms. */
export function stem(w: string): string {
  const once = (x: string) => (x.length <= 4 || /\d/.test(x) ? x : x.replace(/(arna|erna|orna|ningar|ning|ingen|ing|en|et|ar|er|or|es|s|e)$/u, '') || x);
  // two passes: "pumpens" -> "pumpen" -> "pump"
  return once(once(w));
}

const terms = (text: string) => words(text).map(stem);

export interface Doc<T> {
  item: T;
  text: string;
}
export interface Hit<T> {
  item: T;
  score: number;
  matched: string[];
}

export function bm25<T>(docs: Doc<T>[], query: string, opts: { limit?: number; boost?: (item: T) => number } = {}): Hit<T>[] {
  const q = [...new Set(terms(query))];
  if (!q.length) return [];
  const toks = docs.map((d) => terms(d.text));
  const avg = toks.reduce((n, t) => n + t.length, 0) / Math.max(docs.length, 1) || 1;
  const df = new Map<string, number>();
  for (const t of toks) for (const w of new Set(t)) df.set(w, (df.get(w) ?? 0) + 1);
  const N = docs.length;
  const hits: Hit<T>[] = [];
  docs.forEach((d, i) => {
    const tf = new Map<string, number>();
    for (const w of toks[i]!) tf.set(w, (tf.get(w) ?? 0) + 1);
    let score = 0;
    const matched: string[] = [];
    for (const w of q) {
      const f = tf.get(w);
      if (!f) continue;
      matched.push(w);
      const idf = Math.log(1 + (N - (df.get(w) ?? 0) + 0.5) / ((df.get(w) ?? 0) + 0.5));
      score += (idf * f * 2.2) / (f + 1.2 * (0.25 + 0.75 * (toks[i]!.length / avg)));
    }
    if (score > 0) hits.push({ item: d.item, score: score * (opts.boost?.(d.item) ?? 1), matched });
  });
  return hits.sort((a, b) => b.score - a.score).slice(0, opts.limit ?? 20);
}

/** Case-insensitive regex; refuses patterns that are too long (the model's input is untrusted). */
export function regexSearch<T>(docs: Doc<T>[], pattern: string, limit = 20): Hit<T>[] {
  if (pattern.length > 200) throw new Error('Pattern too long (200 characters at most).');
  let re: RegExp;
  try {
    re = new RegExp(pattern, 'iu');
  } catch (e) {
    throw new Error(`Invalid regular expression: ${(e as Error).message}`);
  }
  const out: Hit<T>[] = [];
  for (const d of docs) {
    const m = re.exec(d.text.slice(0, 50_000));
    if (m) out.push({ item: d.item, score: 1, matched: [m[0].slice(0, 80)] });
    if (out.length >= limit) break;
  }
  return out;
}

/** Documents most like `target` (TF-IDF cosine), for "has this happened before?". */
export function similar<T>(docs: Doc<T>[], target: string, limit = 10): Hit<T>[] {
  const toks = docs.map((d) => terms(d.text));
  const df = new Map<string, number>();
  for (const t of toks) for (const w of new Set(t)) df.set(w, (df.get(w) ?? 0) + 1);
  const N = docs.length + 1;
  const vec = (t: string[]) => {
    const tf = new Map<string, number>();
    for (const w of t) tf.set(w, (tf.get(w) ?? 0) + 1);
    const v = new Map<string, number>();
    let norm = 0;
    for (const [w, f] of tf) {
      const x = (1 + Math.log(f)) * Math.log(N / (1 + (df.get(w) ?? 0)) + 1);
      v.set(w, x);
      norm += x * x;
    }
    return { v, norm: Math.sqrt(norm) || 1 };
  };
  const tv = vec(terms(target));
  return docs
    .map((d, i) => {
      const dv = vec(toks[i]!);
      let dot = 0;
      const matched: string[] = [];
      for (const [w, x] of tv.v) {
        const y = dv.v.get(w);
        if (y) {
          dot += x * y;
          matched.push(w);
        }
      }
      return { item: d.item, score: dot / (tv.norm * dv.norm), matched: matched.slice(0, 8) };
    })
    .filter((h) => h.score > 0.05)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/** The part of a long text around the first matched word, for showing a hit. */
export function snippet(text: string, matched: string[], size = 400): string {
  const lower = text.toLowerCase();
  let at = -1;
  for (const m of matched) {
    const i = lower.indexOf(m.toLowerCase());
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  const start = Math.max(0, at - size / 3);
  const s = text.slice(start, start + size).replace(/\s+/g, ' ').trim();
  return (start > 0 ? '…' : '') + s + (start + size < text.length ? '…' : '');
}

/** Splits long text into overlapping chunks so a search hit points at a part, not a whole manual. */
export function chunks(text: string, size = 1500, overlap = 200): { at: number; text: string }[] {
  const out: { at: number; text: string }[] = [];
  for (let at = 0; at < text.length; at += size - overlap) {
    out.push({ at, text: text.slice(at, at + size) });
    if (at + size >= text.length) break;
  }
  return out;
}
