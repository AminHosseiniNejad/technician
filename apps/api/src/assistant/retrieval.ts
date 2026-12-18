/**
 * Retrieval and analysis tools (v0.10, after the Osprey review): finding signals by meaning, walking the signal
 * catalog, ranked logbook and document search, "did anything move around then" over stored samples, an event
 * timeline, and plots that are shown with the answer. All of them read through the same GET routes as the other
 * tools, as the asking user.
 */
import { documentText } from './docText.js';
import { classesInQuery, classify, classLabel, CLASSES, descendants } from './ontology.js';
import { bm25, chunks, regexSearch, similar, snippet, type Doc } from './search.js';
import type { Chart, ToolSpec } from './tools.js';

const enc = encodeURIComponent;
const qs = (o: Record<string, string | number | undefined>) => {
  const p = Object.entries(o).filter(([, v]) => v !== undefined && v !== '');
  return p.length ? '?' + p.map(([k, v]) => `${k}=${enc(String(v))}`).join('&') : '';
};
const V = { type: 'string', description: 'Program version id (from machine_overview).', required: true } as const;
const M = { type: 'string', description: 'Machine id (from find_machines).', required: true } as const;

interface TagLike {
  name: string;
  address?: string;
  datatype?: string;
  comment?: string;
  table?: string;
}
interface IoLike {
  address: string;
  symbol?: string;
  comment?: string;
  direction: string;
  moduleName?: string;
}
interface Entry {
  id: string;
  type: string;
  status: string;
  title: string;
  body: string;
  occurredAt: string;
  safety?: boolean;
  downtimeMinutes?: number;
}
interface Series {
  key: string;
  label: string;
  points: { t: string; v: number | boolean | null; min?: number; max?: number }[];
}

function parseTime(s: string | undefined, name: string, fallback: number): number {
  if (!s) return fallback;
  const t = Date.parse(s);
  if (Number.isNaN(t)) throw new Error(`${name} must be an ISO time, e.g. 2026-12-07T14:30:00Z`);
  return t;
}

async function catalog(get: (u: string) => Promise<unknown>, versionId: string) {
  const tags = (await get(`/api/versions/${enc(versionId)}/tags`)) as TagLike[];
  const io = ((await get(`/api/versions/${enc(versionId)}/io`).catch(() => [])) as IoLike[]) ?? [];
  const ioBySymbol = new Map(io.filter((p) => p.symbol).map((p) => [p.symbol!, p]));
  const members = ((await get(`/api/versions/${enc(versionId)}/db-members`).catch(() => [])) as { key: string; db: string; name: string; datatype: string; comment?: string }[]) ?? [];
  const fromDbs = members.map((m) => ({
    key: m.key,
    name: `${m.db}.${m.name}`,
    address: undefined as string | undefined,
    datatype: m.datatype,
    comment: m.comment,
    io: undefined as string | undefined,
    classes: classify(m.name, m.comment),
  }));
  return [...tags.map((t) => {
    const p = ioBySymbol.get(t.name);
    const comment = [t.comment, p?.comment].filter(Boolean).join(' / ');
    return {
      key: `tag:${t.name}`,
      name: t.name,
      address: t.address ?? p?.address,
      datatype: t.datatype,
      comment: comment || undefined,
      io: p ? `${p.direction} ${p.address}${p.moduleName ? ` on ${p.moduleName}` : ''}` : undefined,
      classes: classify(t.name, comment),
    };
  }), ...fromDbs];
}

const num = (v: number | boolean | null) => (typeof v === 'boolean' ? (v ? 1 : 0) : v);
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2) : NaN;
};
const round = (x: number) => (Number.isFinite(x) ? Number(x.toPrecision(4)) : x);

/** Per series: baseline, extremes, largest step and how unusual the window is (deviation over normal spread). */
export function seriesStats(s: Series) {
  type P = { t: string; v: number; min?: number; max?: number };
  const pts: P[] = [];
  for (const p of s.points) {
    const v = num(p.v);
    if (typeof v === 'number') pts.push({ t: p.t, v, min: p.min, max: p.max });
  }
  if (pts.length < 2) return { key: s.key, label: s.label, samples: pts.length, note: 'too few samples' };
  const isBool = s.points.every((p) => typeof p.v === 'boolean' || p.v === null);
  if (isBool) {
    const changes = pts.filter((p, i) => i > 0 && p.v !== pts[i - 1]!.v).map((p) => `${p.t} → ${p.v ? 'TRUE' : 'FALSE'}`);
    return { key: s.key, label: s.label, samples: pts.length, kind: 'boolean', first: !!pts[0]!.v, last: !!pts[pts.length - 1]!.v, changes: changes.length, changeTimes: changes.slice(0, 10), score: changes.length };
  }
  const vals = pts.map((p) => p.v);
  const base = median(vals);
  const mad = median(vals.map((v) => Math.abs(v - base))) || Math.abs(base) * 0.01 || 1e-9;
  let peak = pts[0]!;
  for (const p of pts) if (Math.abs((p.max ?? p.v) - base) > Math.abs((peak.max ?? peak.v) - base) || Math.abs((p.min ?? p.v) - base) > Math.abs((peak.max ?? peak.v) - base)) peak = p;
  const peakValue = Math.abs((peak.max ?? peak.v) - base) >= Math.abs((peak.min ?? peak.v) - base) ? (peak.max ?? peak.v) : (peak.min ?? peak.v);
  let step = { at: pts[1]!.t, from: pts[0]!.v, to: pts[1]!.v };
  for (let i = 1; i < pts.length; i++) if (Math.abs(pts[i]!.v - pts[i - 1]!.v) > Math.abs(step.to - step.from)) step = { at: pts[i]!.t, from: pts[i - 1]!.v, to: pts[i]!.v };
  return {
    key: s.key,
    label: s.label,
    samples: pts.length,
    kind: 'number',
    baseline: round(base),
    min: round(Math.min(...pts.map((p) => p.min ?? p.v))),
    max: round(Math.max(...pts.map((p) => p.max ?? p.v))),
    peak: { at: peak.t, value: round(peakValue), timesBaseline: base ? round(peakValue / base) : null },
    largestStep: { at: step.at, from: round(step.from), to: round(step.to) },
    score: round(Math.abs(peakValue - base) / mad),
  };
}

async function entriesBetween(get: (u: string) => Promise<unknown>, machineId: string, from: number, to: number): Promise<Entry[]> {
  const all = (await get(`/api/machines/${enc(machineId)}/logbook${qs({ limit: 500 })}`)) as Entry[];
  return all.filter((e) => {
    const t = Date.parse(e.occurredAt);
    return t >= from && t <= to;
  });
}

const docCache = new Map<string, { text: string; note?: string }>();

export const RETRIEVAL_TOOLS: ToolSpec[] = [
  {
    name: 'find_signals',
    description:
      'Find PLC signals by what they mean, in Swedish or English ("the pump motor feedback", "nödstopp", "fläkt"). Covers PLC tags and members of global data blocks. Ranks them by name, comment, I/O comment and device class (an ontology knows that a blower is a fan and a door switch is a guard). Use it before list_tags when the user does not say the exact name.',
    params: { versionId: V, query: { type: 'string', description: 'What the user means, in their words.', required: true } },
    run: async (a, ctx) => {
      const cat = await catalog(ctx.get, a.versionId!);
      const named = classesInQuery(a.query!);
      const wanted = new Map<string, string>();
      for (const c of named) for (const d of descendants(c.id)) wanted.set(d, c.via);
      const docs: Doc<(typeof cat)[number]>[] = cat.map((t) => ({ item: t, text: `${t.name} ${t.comment ?? ''} ${t.io ?? ''} ${t.classes.map((c) => classLabel(c.id, 'en') + ' ' + classLabel(c.id, 'sv')).join(' ')}` }));
      const ranked = new Map<string, { score: number; why: string[] }>();
      for (const h of bm25(docs, a.query!, { limit: 200 })) ranked.set(h.item.key, { score: h.score, why: [`words: ${h.matched.join(', ')}`] });
      for (const t of cat) {
        const hits = t.classes.filter((c) => wanted.has(c.id));
        if (!hits.length) continue;
        const r = ranked.get(t.key) ?? { score: 0, why: [] };
        r.score += 2 * hits.length;
        r.why.push(...hits.map((c) => `class ${c.id} (query word "${wanted.get(c.id)}", tag ${c.via})`));
        ranked.set(t.key, r);
      }
      const byKey = new Map(cat.map((t) => [t.key, t]));
      const results = [...ranked.entries()]
        .sort((x, y) => y[1].score - x[1].score)
        .slice(0, 30)
        .map(([k, r]) => {
          const t = byKey.get(k)!;
          return { key: k, address: t.address, datatype: t.datatype, comment: t.comment, io: t.io, classes: t.classes.map((c) => c.id), why: r.why, score: Number(r.score.toFixed(2)) };
        });
      return {
        title: `Signals matching "${a.query}"`,
        link: `/machines/${await ctx.machineOfVersion(a.versionId!)}/versions/${a.versionId}`,
        data: {
          classesInQuery: named.map((c) => ({ class: c.id, word: c.via })),
          note: 'Classes are guessed from names and comments; check each tag with explain_signal or list_tags before relying on it.',
          results,
        },
      };
    },
  },
  {
    name: 'browse_signals',
    description:
      'Walk the signal catalog of a version step by step. Without a class: the device and signal classes with how many tags each has. With a class (e.g. Safety, Pump, Fault): its subclasses and the tags in it. Use it to see what exists before narrowing down.',
    params: { versionId: V, class: { type: 'string', description: 'Optional class id from an earlier browse_signals result.' } },
    run: async (a, ctx) => {
      const cat = await catalog(ctx.get, a.versionId!);
      const link = `/machines/${await ctx.machineOfVersion(a.versionId!)}/versions/${a.versionId}`;
      const count = (id: string) => cat.filter((t) => t.classes.some((c) => descendants(id).includes(c.id))).length;
      if (!a.class) {
        const top = CLASSES.filter((c) => !c.parent).map((c) => ({ class: c.id, label: c.label, tags: count(c.id), subclasses: CLASSES.filter((s) => s.parent === c.id).map((s) => ({ class: s.id, tags: count(s.id) })) }));
        return { title: 'Signal catalog', link, data: { tags: cat.length, unclassified: cat.filter((t) => !t.classes.length).length, classes: top } };
      }
      const cls = CLASSES.find((c) => c.id.toLowerCase() === a.class!.toLowerCase());
      if (!cls) throw new Error(`Unknown class ${a.class}. Known: ${CLASSES.map((c) => c.id).join(', ')}`);
      const ids = descendants(cls.id);
      return {
        title: `Signal catalog: ${cls.id}`,
        link,
        data: {
          class: cls.id,
          label: cls.label,
          alsoCalled: cls.alt,
          subclasses: CLASSES.filter((s) => s.parent === cls.id).map((s) => ({ class: s.id, tags: count(s.id) })),
          tags: cat.filter((t) => t.classes.some((c) => ids.includes(c.id))).map((t) => ({ key: t.key, address: t.address, comment: t.comment, io: t.io, classes: t.classes.map((c) => `${c.id} (${c.via})`) })),
        },
      };
    },
  },
  {
    name: 'search_logbook',
    description:
      'Ranked search over a machine\'s whole logbook. mode "words" (default) ranks entries by the words; "regex" matches a regular expression; "similar" finds entries most like one entry (entryId) or like the query text ("has this happened before?"). Optional time range.',
    params: {
      machineId: M,
      query: { type: 'string', description: 'Words, a regular expression, or a description of the event.' },
      mode: { type: 'string', description: 'words, regex or similar.' },
      entryId: { type: 'string', description: 'For mode "similar": the entry to compare with.' },
      from: { type: 'string', description: 'Optional start, ISO time.' },
      to: { type: 'string', description: 'Optional end, ISO time.' },
    },
    run: async (a, ctx) => {
      const mode = a.mode ?? 'words';
      if (!['words', 'regex', 'similar'].includes(mode)) throw new Error('mode must be words, regex or similar');
      const from = parseTime(a.from, 'from', 0);
      const to = parseTime(a.to, 'to', 8.64e15);
      const all = ((await ctx.get(`/api/machines/${enc(a.machineId!)}/logbook${qs({ limit: 500 })}`)) as Entry[]).filter((e) => {
        const t = Date.parse(e.occurredAt);
        return t >= from && t <= to && e.id !== a.entryId;
      });
      const docs = all.map((e) => ({ item: e, text: `${e.title}\n${e.body}` }));
      let target = a.query ?? '';
      if (mode === 'similar' && a.entryId) {
        const e = (await ctx.get(`/api/logbook/entries/${enc(a.entryId)}`)) as Entry;
        target = `${e.title}\n${e.body}`;
      }
      if (!target.trim()) throw new Error('Give a query (or an entryId for mode "similar").');
      const hits = mode === 'regex' ? regexSearch(docs, target) : mode === 'similar' ? similar(docs, target) : bm25(docs, target);
      return {
        title: `Logbook search "${(a.query ?? a.entryId ?? '').slice(0, 60)}" (${mode})`,
        link: `/machines/${a.machineId}/logbook`,
        data: {
          searched: all.length,
          method: mode === 'similar' ? 'word overlap (TF-IDF cosine), not meaning' : mode,
          hits: hits.map((h) => ({
            entryId: h.item.id,
            occurredAt: h.item.occurredAt,
            type: h.item.type,
            status: h.item.status,
            safety: h.item.safety || undefined,
            downtimeMinutes: h.item.downtimeMinutes,
            title: h.item.title,
            score: Number(h.score.toFixed(3)),
            excerpt: snippet(`${h.item.title}. ${h.item.body}`, h.matched, 300),
          })),
        },
      };
    },
  },
  {
    name: 'search_documents',
    description:
      'Search inside the text of all documents of a machine (manuals, procedures, reports; text files and PDFs with text) and return the best passages with the document id and the read_document part to open.',
    params: { machineId: M, query: { type: 'string', description: 'What to look for.', required: true } },
    run: async (a, ctx) => {
      const docs = (await ctx.get(`/api/machines/${enc(a.machineId!)}/documents`)) as { id: string; title: string; version: number; contentType: string; bytes: number; sha256: string; fileName: string }[];
      const latest = new Map<string, (typeof docs)[number]>();
      for (const d of docs) if (!latest.has(d.title) || latest.get(d.title)!.version < d.version) latest.set(d.title, d);
      const skipped: string[] = [];
      const parts: Doc<{ documentId: string; title: string; part: number; text: string }>[] = [];
      for (const d of [...latest.values()].slice(0, 40)) {
        if (d.bytes > 20 * 1024 * 1024) {
          skipped.push(`${d.title} (too large)`);
          continue;
        }
        let t = docCache.get(d.sha256);
        if (!t) {
          const raw = await ctx.raw(`/api/documents/${enc(d.id)}/file`);
          t = documentText(raw.body, raw.contentType, raw.fileName);
          if (docCache.size > 100) docCache.delete(docCache.keys().next().value!);
          docCache.set(d.sha256, t);
        }
        if (!t.text.trim()) {
          skipped.push(`${d.title}${t.note ? ` (${t.note})` : ''}`);
          continue;
        }
        for (const c of chunks(t.text)) parts.push({ item: { documentId: d.id, title: d.title, part: Math.floor(c.at / 12_000) + 1, text: c.text }, text: `${d.title}\n${c.text}` });
      }
      const hits = bm25(parts, a.query!, { limit: 8 });
      return {
        title: `Documents: "${a.query}"`,
        link: `/machines/${a.machineId}/documents`,
        data: {
          documentsSearched: latest.size - skipped.length,
          notSearched: skipped,
          hits: hits.map((h) => ({ documentId: h.item.documentId, title: h.item.title, readDocumentPart: h.item.part, score: Number(h.score.toFixed(3)), passage: snippet(h.item.text, h.matched, 700) })),
        },
      };
    },
  },
  {
    name: 'analyze_window',
    description:
      'Did anything unusual happen around a time? Reads the stored samples of every trended signal of a machine (or the given keys) in a window and ranks them by how far they moved from their own baseline: peak, times baseline, largest step and when. Use for "we lost X around 14:30, did anything else move?". Only signals the gateway samples are covered.',
    params: {
      machineId: M,
      from: { type: 'string', description: 'Start, ISO time.', required: true },
      to: { type: 'string', description: 'End, ISO time.', required: true },
      keys: { type: 'string', description: 'Optional comma-separated item keys; default all trended signals.' },
    },
    run: async (a, ctx) => {
      const from = parseTime(a.from, 'from', 0);
      const to = parseTime(a.to, 'to', 0);
      if (to <= from) throw new Error('to must be after from');
      if (to - from > 7 * 86400_000) throw new Error('Window too long: at most 7 days.');
      let keys = a.keys?.split(',').map((k) => k.trim()).filter(Boolean) ?? [];
      if (!keys.length) keys = ((await ctx.get(`/api/machines/${enc(a.machineId!)}/trends`)) as { key: string }[]).map((t) => t.key);
      if (!keys.length) throw new Error('No signals are trended on this machine, so there is no history to analyse.');
      keys = [...new Set(keys)].slice(0, 200);
      const series: Series[] = [];
      for (let i = 0; i < keys.length; i += 50)
        series.push(...((await ctx.get(`/api/machines/${enc(a.machineId!)}/samples${qs({ keys: keys.slice(i, i + 50).join(','), from: new Date(from).toISOString(), to: new Date(to).toISOString(), maxPoints: 600 })}`)) as Series[]));
      const stats = series.map(seriesStats).sort((x, y) => ((y as { score?: number }).score ?? -1) - ((x as { score?: number }).score ?? -1));
      return {
        title: `Window analysis ${new Date(from).toISOString().slice(0, 16)}–${new Date(to).toISOString().slice(11, 16)}`,
        link: `/machines/${a.machineId}/online`,
        data: {
          window: { from: new Date(from).toISOString(), to: new Date(to).toISOString() },
          signals: series.length,
          method: 'score = largest deviation from the window median divided by the median absolute deviation; booleans: number of changes. Sampling gaps hide short events.',
          ranked: stats.slice(0, 25),
          rest: stats.length > 25 ? `${stats.length - 25} more signals with lower scores` : undefined,
        },
      };
    },
  },
  {
    name: 'timeline',
    description:
      'Everything recorded for a machine around a time, in time order: PLC alarms and diagnostic events from the gateway and logbook entries (faults, fixes, notes). Use it to link a stop or alarm to the logbook entries that explain it.',
    params: {
      machineId: M,
      at: { type: 'string', description: 'Centre time, ISO.', required: true },
      minutes: { type: 'integer', description: 'Minutes before and after (default 30, at most 1440).' },
    },
    run: async (a, ctx) => {
      const at = parseTime(a.at, 'at', 0);
      const m = Math.min(Math.max(Number(a.minutes) || 30, 1), 1440) * 60_000;
      const from = at - m;
      const to = at + m;
      const items: { t: string; source: string; text: string; ref: string }[] = [];
      for (const e of await entriesBetween(ctx.get, a.machineId!, from, to))
        items.push({ t: new Date(e.occurredAt).toISOString(), source: `logbook ${e.type}${e.safety ? ' (safety)' : ''}`, text: `${e.title}: ${e.body.slice(0, 300)}`, ref: `entryId ${e.id}` });
      let online = 'included';
      try {
        const ev = (await ctx.get(`/api/machines/${enc(a.machineId!)}/online/events${qs({ from: new Date(from).toISOString(), to: new Date(to).toISOString(), limit: 100 })}`)) as { seq: number; kind: string; text: string; state?: string; sourceTime: string }[];
        for (const e of ev) items.push({ t: e.sourceTime, source: `PLC ${e.kind}${e.state ? ` ${e.state}` : ''}`, text: e.text, ref: `seq ${e.seq}` });
      } catch {
        online = 'not available (no online connection or no access)';
      }
      items.sort((x, y) => x.t.localeCompare(y.t));
      return {
        title: `Timeline around ${new Date(at).toISOString().slice(0, 16).replace('T', ' ')}`,
        link: `/machines/${a.machineId}/logbook`,
        data: { window: { from: new Date(from).toISOString(), to: new Date(to).toISOString() }, plcEvents: online, items },
      };
    },
  },
  {
    name: 'plot',
    description:
      'Draw stored signal history as a chart that is shown with your answer (logbook entries in the window are marked on it). You get summary numbers back; the person sees the chart. Use after you know which signals matter. Cite the plot source when you describe it.',
    params: {
      machineId: M,
      keys: { type: 'string', description: 'Comma-separated item keys (max 6).', required: true },
      from: { type: 'string', description: 'Start, ISO time.', required: true },
      to: { type: 'string', description: 'End, ISO time.', required: true },
      title: { type: 'string', description: 'Chart title.', required: true },
    },
    run: async (a, ctx) => {
      const from = parseTime(a.from, 'from', 0);
      const to = parseTime(a.to, 'to', 0);
      if (to <= from) throw new Error('to must be after from');
      const keys = a.keys!.split(',').map((k) => k.trim()).filter(Boolean).slice(0, 6);
      const series = (await ctx.get(`/api/machines/${enc(a.machineId!)}/samples${qs({ keys: keys.join(','), from: new Date(from).toISOString(), to: new Date(to).toISOString(), maxPoints: 400 })}`)) as Series[];
      const markers = (await entriesBetween(ctx.get, a.machineId!, from, to).catch(() => [] as Entry[])).map((e) => ({ t: new Date(e.occurredAt).toISOString(), label: e.title.slice(0, 60) }));
      const chart: Chart = { title: a.title!.slice(0, 120), from: new Date(from).toISOString(), to: new Date(to).toISOString(), series: series.map((s) => ({ key: s.key, label: s.label, points: s.points.map((p) => ({ t: p.t, v: num(p.v) })) })), markers };
      return {
        title: `Plot: ${chart.title}`,
        link: `/machines/${a.machineId}/online`,
        chart,
        data: { chart: chart.title, window: { from: chart.from, to: chart.to }, series: series.map(seriesStats), markers },
      };
    },
  },
];
