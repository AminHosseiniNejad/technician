/**
 * AI-generated machine documents. The assistant drafts a document of a fixed kind (or from an admin's own
 * instruction) from the machine's records, with a source for every sentence; an admin reviews and edits the draft,
 * and only then is it stored with the machine's documents.
 *
 * AI Act Art. 50 marking on every stored file: a visible notice at the top, machine-readable metadata (meta tags and
 * a JSON-LD block) naming the model, the reviewer and whether unverified sentences were accepted, and the list of
 * sources. The document list and the public QR page show an "AI" badge.
 *
 * Never drafted by AI: declarations of conformity, circuit diagrams, risk assessments, safety instructions that
 * replace the builder's manual.
 */
import type { AiDocumentKind } from '@technician/api-contract';

export type Lang = 'sv' | 'en';

export interface KindSpec {
  category: string;
  title: Record<Lang, string>;
  /** What to write; the answer rules (sources, identifiers, safety) come from the assistant's system prompt. */
  brief: Record<Lang, string>;
}

const FORMAT = {
  en: 'Write it as a document, not as a chat answer: a level-1 heading with the title, then level-2 headings for the sections, short paragraphs, lists and tables where they help. No greeting, no questions back, no closing remarks. Cite a source at the end of every sentence that states a fact.',
  sv: 'Skriv det som ett dokument, inte som ett chattsvar: en rubrik på nivå 1 med titeln, sedan rubriker på nivå 2 för avsnitten, korta stycken, listor och tabeller där de hjälper. Ingen hälsning, inga motfrågor, ingen avslutning. Ange en källa i slutet av varje mening som påstår något.',
};

export const KINDS: Record<AiDocumentKind, KindSpec> = {
  troubleshooting: {
    category: 'manual',
    title: { en: 'Troubleshooting guide', sv: 'Felsökningsguide' },
    brief: {
      en: 'Write a troubleshooting guide for this machine. For the alarms that occur (most frequent first, from the analysed alarm logs and the alarm list), give what triggers each alarm in the PLC program and the first checks, and add what the logbook shows about earlier occurrences and their fixes. End with recurring faults found in the logbook that have no alarm.',
      sv: 'Skriv en felsökningsguide för maskinen. För larmen som förekommer (de vanligaste först, ur de analyserade larmloggarna och larmlistan): vad som utlöser larmet i PLC-programmet och de första kontrollerna, och vad loggboken visar om tidigare tillfällen och åtgärder. Avsluta med återkommande fel i loggboken som saknar larm.',
    },
  },
  maintenance: {
    category: 'manual',
    title: { en: 'Maintenance notes', sv: 'Underhållsanvisning' },
    brief: {
      en: 'Write maintenance notes for this machine: the recurring work and faults recorded in the logbook (with dates and fixes), the hardware and its lifecycle status (spare parts, discontinued modules), counters or run-time values in the program that point to wear, and the documents a technician should have at hand.',
      sv: 'Skriv en underhållsanvisning för maskinen: återkommande arbeten och fel i loggboken (med datum och åtgärder), hårdvaran och dess livscykelstatus (reservdelar, utgångna moduler), räknare eller drifttider i programmet som tyder på slitage, och de dokument en tekniker bör ha till hands.',
    },
  },
  operating: {
    category: 'manual',
    title: { en: 'Controls and operating modes', sv: 'Manöver och driftlägen' },
    brief: {
      en: 'Describe how the machine is controlled: the operating modes and how the program switches between them, the HMI screens and what each one shows or controls, the start, stop and reset conditions, and the operator inputs on the I/O list. This is a description of the program for technicians, not operating instructions that replace the builder’s manual.',
      sv: 'Beskriv hur maskinen styrs: driftlägena och hur programmet växlar mellan dem, HMI-bilderna och vad var och en visar eller styr, villkoren för start, stopp och återställning, och operatörens ingångar i I/O-listan. Det är en beskrivning av programmet för tekniker, inte en bruksanvisning som ersätter maskinbyggarens.',
    },
  },
  signals: {
    category: 'manual',
    title: { en: 'Signal and I/O description', sv: 'Signal- och I/O-beskrivning' },
    brief: {
      en: 'Describe the machine’s signals grouped by function (drives, valves, sensors, safety, operator controls): for each group the I/O points with address, symbol and comment, and where the program uses them. Mark safety-related signals.',
      sv: 'Beskriv maskinens signaler grupperade efter funktion (drivningar, ventiler, givare, säkerhet, manöverdon): för varje grupp I/O-punkterna med adress, symbol och kommentar, och var programmet använder dem. Markera säkerhetsrelaterade signaler.',
    },
  },
  handover: {
    category: 'handover-report',
    title: { en: 'Handover summary', sv: 'Överlämningssammanfattning' },
    brief: {
      en: 'Write a handover summary of this machine: identification, the program versions and what changed between the last two, the hardware and its lifecycle status, open items and recent faults from the logbook, compliance data on record, and the loop checks done.',
      sv: 'Skriv en överlämningssammanfattning av maskinen: identifiering, programversionerna och vad som ändrades mellan de två senaste, hårdvaran och dess livscykelstatus, öppna punkter och senaste fel i loggboken, registrerade uppgifter om överensstämmelse och utförda slingkontroller.',
    },
  },
  custom: {
    category: 'other',
    title: { en: 'Document', sv: 'Dokument' },
    brief: { en: '', sv: '' },
  },
};

export const KIND_IDS = Object.keys(KINDS) as AiDocumentKind[];

/** Documents the AI must never write, whatever the instruction says. */
const NEVER =
  /\b(declaration of conformity|eu-försäkran|försäkran om överensstämmelse|risk ?assessment|riskbedömning|riskanalys|circuit diagram|kretsschema|elschema)\b/i;
export const forbiddenKind = (text: string) => NEVER.test(text);

export function draftQuestion(kind: AiDocumentKind, lang: Lang, title: string, instructions?: string): string {
  const spec = KINDS[kind];
  const own = instructions?.trim();
  const brief = kind === 'custom' ? own ?? '' : spec.brief[lang] + (own ? `\n\n${lang === 'sv' ? 'Dessutom' : 'In addition'}: ${own}` : '');
  return `${lang === 'sv' ? 'Dokumentets titel' : 'Document title'}: ${title}\n\n${brief}\n\n${FORMAT[lang]}`;
}

// ---------------------------------------------------------------- HTML

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function inline(s: string): string {
  return esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/\[(S\d+(?:\s*,\s*S\d+)*)\]/g, '<span class="src">[$1]</span>');
}

/** Small Markdown subset (headings, paragraphs, lists, tables, code blocks, quotes) to safe HTML. */
export function markdownToHtml(md: string): string {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let i = 0;
  const isTableSep = (l: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
  const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  while (i < lines.length) {
    const line = lines[i]!;
    if (/^\s*```/.test(line)) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i]!)) code.push(lines[i++]!);
      i++;
      out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`);
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      const level = Math.min(h[1]!.length + 1, 6); // the page's own h1 is the document title
      out.push(`<h${level}>${inline(h[2]!.trim())}</h${level}>`);
      i++;
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1]!)) {
      const head = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.includes('|') && lines[i]!.trim()) rows.push(cells(lines[i++]!));
      out.push(
        `<table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`,
      );
      continue;
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]/.test(line);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i]!)) items.push(lines[i++]!.replace(/^\s*([-*+]|\d+[.)])\s+/, ''));
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}>${items.map((t) => `<li>${inline(t)}</li>`).join('')}</${tag}>`);
      continue;
    }
    if (/^\s*>/.test(line)) {
      const q: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i]!)) q.push(lines[i++]!.replace(/^\s*>\s?/, ''));
      out.push(`<blockquote>${inline(q.join(' '))}</blockquote>`);
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !/^(#{1,6}\s|\s*```|\s*([-*+]|\d+[.)])\s+|\s*>)/.test(lines[i]!)) para.push(lines[i++]!.trim());
    out.push(`<p>${inline(para.join(' '))}</p>`);
  }
  return out.join('\n');
}

const L = {
  en: {
    notice: (model: string, date: string, reviewer: string) =>
      `This document was generated by an AI system (${model}) from this machine's records in Technician on ${date}, and reviewed and published by ${reviewer}. Every statement cites the record it comes from (S1, S2 …, listed at the end). Check it against the machine before relying on it; it does not replace the machine builder's documentation.`,
    unchecked: (n: number) => `${n} sentence(s) could not be verified against the records and were accepted by the reviewer as they stand.`,
    edited: 'The reviewer edited the AI text before publishing.',
    sources: 'Sources',
  },
  sv: {
    notice: (model: string, date: string, reviewer: string) =>
      `Dokumentet har genererats av ett AI-system (${model}) utifrån maskinens uppgifter i Technician ${date} och har granskats och publicerats av ${reviewer}. Varje påstående anger uppgiften det bygger på (S1, S2 …, listade sist). Kontrollera mot maskinen innan du förlitar dig på det; det ersätter inte maskinbyggarens dokumentation.`,
    unchecked: (n: number) => `${n} mening(ar) kunde inte kontrolleras mot uppgifterna och godtogs av granskaren som de står.`,
    edited: 'Granskaren redigerade AI-texten före publicering.',
    sources: 'Källor',
  },
} as const;

export interface RenderInput {
  title: string;
  language: Lang;
  body: string;
  model: string;
  machineName: string;
  createdAt: string;
  reviewer: string;
  reviewedAt: string;
  edited: boolean;
  unchecked: number;
  sources: { id: string; title: string; link?: string }[];
}

export function aiDocumentHtml(d: RenderInput): string {
  const l = L[d.language];
  // the body's own level-1 heading repeats the title: drop it
  const body = d.body.replace(/^\s*#\s+[^\n]*\n/, '');
  const cited = new Set([...body.matchAll(/S\d+/g)].map((m) => m[0]));
  const sources = d.sources.filter((s) => cited.has(s.id));
  const meta = {
    '@context': 'https://schema.org',
    '@type': 'TechArticle',
    name: d.title,
    about: d.machineName,
    inLanguage: d.language,
    dateCreated: d.createdAt,
    datePublished: d.reviewedAt,
    aiGenerated: true,
    aiModel: d.model,
    editedByReviewer: d.edited,
    unverifiedSentencesAccepted: d.unchecked,
    reviewedBy: { name: d.reviewer, date: d.reviewedAt },
  };
  return `<!DOCTYPE html>
<html lang="${d.language}">
<head>
<meta charset="utf-8">
<title>${esc(d.title)} – ${esc(d.machineName)}</title>
<meta name="ai-generated" content="true">
<meta name="ai-model" content="${esc(d.model)}">
<meta name="generator" content="Technician AI document">
<script type="application/ld+json">${JSON.stringify(meta).replace(/</g, '\\u003c')}</script>
<style>
body{font:11pt/1.45 system-ui,sans-serif;margin:16mm;color:#111;max-width:180mm}
h1{font-size:18pt;margin:0 0 4px}h2{font-size:14pt;margin:18px 0 6px;border-bottom:1px solid #999}h3{font-size:12pt;margin:14px 0 4px}
table{border-collapse:collapse;width:100%;font-size:9pt;margin:6px 0}th,td{border:1px solid #bbb;padding:2px 4px;text-align:left;vertical-align:top}
.src{color:#555;font-size:8pt}.notice{border:1px solid #c90;background:#fff8e0;padding:6px 8px;font-size:9pt}
.badge{font-size:8pt;border:1px solid #555;border-radius:3px;padding:0 4px;margin-left:6px;vertical-align:middle}
code,pre{font-family:ui-monospace,Consolas,monospace;font-size:0.92em}pre{background:#f4f4f4;padding:6px;overflow:auto}
blockquote{border-left:3px solid #bbb;margin:6px 0;padding-left:8px;color:#333}
</style>
</head>
<body>
<h1>${esc(d.title)}<span class="badge">AI</span></h1>
<p>${esc(d.machineName)} · ${d.language.toUpperCase()} · ${esc(d.reviewedAt.slice(0, 10))}</p>
<p class="notice">${esc(l.notice(d.model, d.createdAt.slice(0, 10), d.reviewer))}${d.edited ? ` ${esc(l.edited)}` : ''}${d.unchecked ? ` ${esc(l.unchecked(d.unchecked))}` : ''}</p>
${markdownToHtml(body)}
${sources.length ? `<section><h2>${l.sources}</h2><ul>${sources.map((s) => `<li>[${esc(s.id)}] ${esc(s.title)}</li>`).join('')}</ul></section>` : ''}
</body>
</html>`;
}
