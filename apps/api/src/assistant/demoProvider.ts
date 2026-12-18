/**
 * Built-in test model (TECHNICIAN_AI_PROVIDER=demo). No AI and no network: it plays the part of a model so the
 * assistant, AI document drafts, the maintenance annex and the watchdog can be tried for free. It calls the same
 * read-only tools a model would, chosen by the topic of the request (signals and I/O, troubleshooting, maintenance,
 * controls and HMI, handover), then writes fixed-pattern sentences from what those tools returned, each citing its
 * source, so the source check, review, publishing and AI marking all run as they do with a real model.
 *
 * It does not understand the question. Never use it for real work: the admin sees "no AI" before switching it on,
 * and its answers and documents say so in a heading.
 */
import type { AiDocumentKind } from '@technician/api-contract';
import { KINDS } from '../documents/aiDocument.js';
import type { AssistantProvider, Block, Msg, ProviderRequest, ProviderResponse } from './provider.js';

export const DEMO_MODEL = 'technician-demo';

type Lang = 'sv' | 'en';
export type Topic = Exclude<AiDocumentKind, 'custom'>;
interface Src {
  id: string;
  title: string;
  tool?: string;
  input?: Record<string, unknown>;
  text: string;
}
type Section = 'overview' | 'signals' | 'alarms' | 'hmi' | 'hardware' | 'loops' | 'logbook' | 'documents' | 'other';

const SOURCE = /<source id="(S\d+)" title="([^"]*)">\n([\s\S]*?)\n<\/source>/g;
/** Items listed per source; the counts in the lead sentence cover all of them. */
const MAX_ITEMS = 30;

const L = {
  en: {
    heading: 'Test model: written without AI',
    machine: (name: string, where: string) => `The machine is ${name}${where}`,
    versions: (n: number, newest: string) => `It has ${n} program version${n === 1 ? '' : 's'}, the newest is ${newest}`,
    noVersions: 'No program version has been uploaded for it',
    logbook: (n: number, fault: boolean) => `The logbook lists ${n} ${fault ? 'fault ' : ''}entr${n === 1 ? 'y' : 'ies'}`,
    entry: (title: string, type: string, status: string, when: string) => `${title} (${type}, ${status}, ${when})`,
    noEntries: (fault: boolean) => (fault ? 'The logbook has no fault entries for this machine' : 'The logbook has no entries for this machine'),
    documents: (n: number) => `There ${n === 1 ? 'is 1 stored document' : `are ${n} stored documents`}`,
    noDocuments: 'No documents are stored for this machine',
    machines: (n: number) => `${n} machine${n === 1 ? '' : 's'} can be seen`,
    io: (inputs: number, outputs: number, safety: number) =>
      `The I/O list has ${inputs} input${inputs === 1 ? '' : 's'} and ${outputs} output${outputs === 1 ? '' : 's'}${safety ? `, ${safety} of them safety-related` : ''}`,
    noIo: 'The I/O list of the newest version is empty',
    ioRow: (dir: string, kind: string, module: string, slot: string, channel: string) => `${dir}, ${kind}, ${module} slot ${slot} channel ${channel}`,
    symbol: 'symbol',
    safetyMark: 'safety-related',
    shown: (n: number, total: number) => (n < total ? ` (the first ${n} are listed)` : ''),
    tags: (n: number) => `The program has ${n} PLC tag${n === 1 ? '' : 's'}`,
    noTags: 'The newest version has no PLC tags',
    alarms: (n: number) => `${n} alarm${n === 1 ? ' is' : 's are'} defined in the program and on the HMI`,
    noAlarms: 'No alarms are defined in the program or on the HMI',
    trigger: 'trigger',
    hardware: (n: number) => `The hardware configuration has ${n} item${n === 1 ? '' : 's'}`,
    noHardware: 'The newest version has no hardware configuration',
    firmware: 'firmware',
    slot: 'slot',
    hmi: (name: string, type: string, n: number, start: string) => `${name} is a ${type} with ${n} screen${n === 1 ? '' : 's'}${start ? `, start screen ${start}` : ''}`,
    noHmi: 'The newest version has no HMI device',
    screen: (name: string, no: string, folder: string, items: string) => `${name} (${no ? `screen ${no}, ` : ''}${folder ? `folder ${folder}, ` : ''}${items} items)`,
    loops: (n: number) => `${n} loop check${n === 1 ? ' is' : 's are'} recorded`,
    noLoops: 'No loop checks are recorded for this machine',
    loop: (title: string, status: string, ok: string, total: string) => `${title} (${status}, ${ok} of ${total} points OK)`,
    read: (title: string) => `The source ${title} was read`,
    cut: (n: string, total: string) => `Only the first ${n} of ${total} items were read`,
    failed: 'The records could not be read with the tools this test model uses',
    safety: '⚠ Follow the site safety rules and lockout before working on the machine.',
    sections: {
      overview: 'Machine and program',
      signals: 'Signals and I/O',
      alarms: 'Alarms',
      hmi: 'HMI screens',
      hardware: 'Hardware',
      loops: 'Loop checks',
      logbook: 'Logbook',
      documents: 'Documents',
      other: 'Other sources',
    },
    annex: (title: string) => `This section is based on ${title}`,
  },
  sv: {
    heading: 'Testmodell: skrivet utan AI',
    machine: (name: string, where: string) => `Maskinen är ${name}${where}`,
    versions: (n: number, newest: string) => `Den har ${n} programversion${n === 1 ? '' : 'er'}, den nyaste är ${newest}`,
    noVersions: 'Ingen programversion har laddats upp för den',
    logbook: (n: number, fault: boolean) => `Loggboken har ${n} ${fault ? 'felpost' : 'post'}${n === 1 ? '' : 'er'}`,
    entry: (title: string, type: string, status: string, when: string) => `${title} (${type}, ${status}, ${when})`,
    noEntries: (fault: boolean) => (fault ? 'Loggboken har inga felposter för den här maskinen' : 'Loggboken har inga poster för den här maskinen'),
    documents: (n: number) => `Det finns ${n} lagrade dokument`,
    noDocuments: 'Inga dokument är lagrade för den här maskinen',
    machines: (n: number) => `${n} maskin${n === 1 ? '' : 'er'} syns`,
    io: (inputs: number, outputs: number, safety: number) =>
      `I/O-listan har ${inputs} ingång${inputs === 1 ? '' : 'ar'} och ${outputs} utgång${outputs === 1 ? '' : 'ar'}${safety ? `, varav ${safety} säkerhetsrelaterade` : ''}`,
    noIo: 'I/O-listan för den nyaste versionen är tom',
    ioRow: (dir: string, kind: string, module: string, slot: string, channel: string) => `${dir}, ${kind}, ${module} plats ${slot} kanal ${channel}`,
    symbol: 'symbol',
    safetyMark: 'säkerhetsrelaterad',
    shown: (n: number, total: number) => (n < total ? ` (de första ${n} listas)` : ''),
    tags: (n: number) => `Programmet har ${n} PLC-tagg${n === 1 ? '' : 'ar'}`,
    noTags: 'Den nyaste versionen har inga PLC-taggar',
    alarms: (n: number) => `${n} larm är definierade i programmet och på HMI`,
    noAlarms: 'Inga larm är definierade i programmet eller på HMI',
    trigger: 'utlöses av',
    hardware: (n: number) => `Hårdvarukonfigurationen har ${n} enhet${n === 1 ? '' : 'er'}`,
    noHardware: 'Den nyaste versionen saknar hårdvarukonfiguration',
    firmware: 'firmware',
    slot: 'plats',
    hmi: (name: string, type: string, n: number, start: string) => `${name} är en ${type} med ${n} bild${n === 1 ? '' : 'er'}${start ? `, startbild ${start}` : ''}`,
    noHmi: 'Den nyaste versionen har ingen HMI-enhet',
    screen: (name: string, no: string, folder: string, items: string) => `${name} (${no ? `bild ${no}, ` : ''}${folder ? `mapp ${folder}, ` : ''}${items} objekt)`,
    loops: (n: number) => `${n} slingkontroll${n === 1 ? '' : 'er'} är registrerade`,
    noLoops: 'Inga slingkontroller är registrerade för den här maskinen',
    loop: (title: string, status: string, ok: string, total: string) => `${title} (${status}, ${ok} av ${total} punkter OK)`,
    read: (title: string) => `Källan ${title} lästes`,
    cut: (n: string, total: string) => `Bara de första ${n} av ${total} posterna lästes`,
    failed: 'Uppgifterna kunde inte läsas med de verktyg testmodellen använder',
    safety: '⚠ Följ platsens säkerhetsregler och lås ut maskinen innan arbete på den.',
    sections: {
      overview: 'Maskin och program',
      signals: 'Signaler och I/O',
      alarms: 'Larm',
      hmi: 'HMI-bilder',
      hardware: 'Hårdvara',
      loops: 'Slingkontroller',
      logbook: 'Loggbok',
      documents: 'Dokument',
      other: 'Övriga källor',
    },
    annex: (title: string) => `Avsnittet bygger på ${title}`,
  },
} as const;

/**
 * Record text inside a sentence: no backticks, citations or Markdown that would change how the source check or the
 * renderer reads it, and no sentence ends inside it (the check splits sentences at ". " + capital letter).
 */
export function clean(s: unknown, max = 90): string {
  let t = String(s ?? '')
    // % too: a PLC address in a source title is not in the source text the annex check compares with
    .replace(/[`[\]|*#<>%]/g, ' ')
    .replace(/([.!?])(\s)/g, ',$2')
    .replace(/\s+/g, ' ')
    .trim();
  if (t.length > max) t = t.slice(0, max - 1).replace(/\s+\S*$/, '') + '…';
  return t.replace(/[.!?,;:]+$/, '');
}

/**
 * A PLC identifier in backticks, exactly as in the source (the check looks it up there). Empty when it cannot be
 * written safely as one: backticks, line breaks, or a sentence end inside it.
 */
function ident(s: unknown): string {
  const v = typeof s === 'string' ? s.trim() : typeof s === 'number' ? String(s) : '';
  return !v || v.length > 80 || /[`\n]|[.!?]\s/.test(v) ? '' : `\`${v}\``;
}

const listOf = (v: unknown): Record<string, unknown>[] => {
  if (Array.isArray(v)) return v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
  if (v && typeof v === 'object') {
    for (const k of ['items', 'entries', 'rows', 'machines', 'documents', 'devices']) {
      const x = (v as Record<string, unknown>)[k];
      if (Array.isArray(x)) return listOf(x);
    }
  }
  return [];
};

const parse = (text: string): unknown => {
  // a long list comes back as its first items plus a note ("[cut: first 80 of 96 items shown ...]")
  const body = text.replace(/\n\[cut[^\n]*\]\s*$/, '');
  try {
    return JSON.parse(body);
  } catch {
    return undefined; // cut inside an object, or plain text
  }
};

/** The language of the question itself (as a model would answer), else the user's app language from the context. */
function languageOf(question: string): Lang {
  const asked = question.replace(/<context>[\s\S]*?<\/context>/, '');
  if (/[åäöÅÄÖ]|\b(?:vad|hur|varför|vilken|vilka|när|finns|maskinen|och|är)\b/i.test(asked)) return 'sv';
  if (/\b(?:what|how|why|which|when|where|is|are|the|does|do)\b/i.test(asked)) return 'en';
  return /(?:User|App) language[^:]*: Swedish/.test(question) ? 'sv' : 'en';
}

/** What the request is about: a document kind's brief, else words in the question (own instructions, chat). */
export function topicOf(question: string): Topic {
  const topics: Topic[] = ['signals', 'troubleshooting', 'maintenance', 'operating', 'handover'];
  for (const k of topics) if (question.includes(KINDS[k].brief.en) || question.includes(KINDS[k].brief.sv)) return k;
  const q = question.replace(/<context>[\s\S]*?<\/context>/, '').toLowerCase();
  if (/\b(signals?|i\/o|io|inputs?|outputs?|tags?|sensors?|signaler|ingång\w*|utgång\w*|taggar|givare)\b/.test(q)) return 'signals';
  if (/(alarm|larm|fault|felsök|troubleshoot|\bfel\b|\bstopp?s?\b|trips?\b)/.test(q)) return 'troubleshooting';
  if (/(maintenance|underhåll|spare|reservdel|hardware|hårdvara|modules?\b|moduler|loop check|slingkontroll)/.test(q)) return 'maintenance';
  if (/(hmi|screens?\b|bilder|operat|modes?\b|driftläge|manöver)/.test(q)) return 'operating';
  return 'handover';
}

/** Tools per topic; v = needs the newest version id, m = the machine id. */
const PLAN: Record<Topic, { name: string; on: 'm' | 'v'; extra?: Record<string, string> }[]> = {
  signals: [
    { name: 'io_list', on: 'v' },
    { name: 'list_tags', on: 'v' },
  ],
  troubleshooting: [
    { name: 'program_alarms', on: 'v' },
    { name: 'logbook', on: 'm', extra: { type: 'fault' } },
  ],
  maintenance: [
    { name: 'hardware', on: 'v' },
    { name: 'loop_checks', on: 'm' },
    { name: 'logbook', on: 'm' },
    { name: 'documents', on: 'm' },
  ],
  operating: [
    { name: 'hmi_overview', on: 'v' },
    { name: 'list_tags', on: 'v' },
  ],
  handover: [
    { name: 'logbook', on: 'm' },
    { name: 'hardware', on: 'v' },
    { name: 'loop_checks', on: 'm' },
    { name: 'documents', on: 'm' },
  ],
};

export function toolCalls(question: string): { name: string; input: Record<string, unknown> }[] {
  const machineId = /machineId ([\w-]+)/.exec(question)?.[1];
  if (!machineId) return [{ name: 'find_machines', input: { query: '' } }];
  const versionId = /newest versionId ([\w-]+)/.exec(question)?.[1];
  const calls: { name: string; input: Record<string, unknown> }[] = [{ name: 'machine_overview', input: { machineId } }];
  for (const p of PLAN[topicOf(question)]) {
    if (p.on === 'v' && !versionId) continue;
    calls.push({ name: p.name, input: { ...(p.on === 'v' ? { versionId } : { machineId }), ...p.extra } });
  }
  return calls;
}

const day = (iso: unknown) => (typeof iso === 'string' ? iso.slice(0, 10) : '');

function textOf(m: Msg): string {
  if (typeof m.content === 'string') return m.content;
  return (m.content ?? []).map((b) => (b.type === 'text' ? b.text : '')).join('');
}

function sourcesIn(text: string): Src[] {
  return [...text.matchAll(SOURCE)].map((m) => ({ id: m[1]!, title: m[2]!, text: m[3]! }));
}

/** Facts from one source as sentences (without the citation and full stop), and list items. */
function factsOf(s: Src, lang: Lang): { section: Section; lines: string[]; list?: string[] } {
  const t = L[lang];
  const data = parse(s.text);
  const unreadable = data === undefined;
  const items = listOf(data);
  const shown = (n: number) => t.shown(Math.min(n, MAX_ITEMS), n);
  switch (s.tool) {
    case 'machine_overview': {
      if (!data || typeof data !== 'object') break;
      const d = data as { machine?: Record<string, unknown>; versions?: unknown };
      const m = d.machine ?? {};
      const where = [m.site, m.line].filter(Boolean).map((x) => clean(x, 40)).join(', ');
      const lines = [t.machine(clean(m.name, 60), where ? ` (${where})` : '')];
      const versions = listOf(d.versions);
      const v = versions[0];
      if (v) {
        const label = v.label ? ` "${clean(v.label, 40)}"` : '';
        lines.push(t.versions(versions.length, `version ${clean(v.seq, 6)}${label}, ${day(v.createdAt)}`));
      } else lines.push(t.noVersions);
      return { section: 'overview', lines };
    }
    case 'logbook': {
      if (unreadable) break;
      const fault = s.input?.type === 'fault';
      if (!items.length) return { section: 'logbook', lines: [t.noEntries(fault)] };
      return {
        section: 'logbook',
        lines: [t.logbook(items.length, fault) + t.shown(Math.min(items.length, 8), items.length)],
        list: items.slice(0, 8).map((e) => t.entry(clean(e.title, 70), clean(e.type, 15), clean(e.status, 15), day(e.occurredAt ?? e.createdAt))),
      };
    }
    case 'documents': {
      if (unreadable) break;
      if (!items.length) return { section: 'documents', lines: [t.noDocuments] };
      return {
        section: 'documents',
        lines: [t.documents(items.length)],
        list: items.slice(0, 10).map((d) => `${clean(d.title, 70)} (${clean(d.category, 25)}, v${clean(d.version, 4)})`),
      };
    }
    case 'find_machines':
      if (unreadable) break;
      return { section: 'overview', lines: [t.machines(items.length)], list: items.slice(0, 10).map((m) => clean(m.name, 60)) };
    case 'io_list': {
      if (unreadable) break;
      if (!items.length) return { section: 'signals', lines: [t.noIo] };
      const inputs = items.filter((r) => r.direction === 'input').length;
      const safety = items.filter((r) => r.safety === true).length;
      // points with a symbol first: they say more
      const sym = (r: Record<string, unknown>) => r.symbol ?? r.tag ?? r.tagName;
      const rows = [...items].sort((a, b) => Number(!sym(a)) - Number(!sym(b))).slice(0, MAX_ITEMS);
      return {
        section: 'signals',
        lines: [t.io(inputs, items.length - inputs, safety) + shown(items.length)],
        list: rows.map((r) => {
          const addr = ident(r.address) || clean(r.key, 50);
          const symbol = ident(sym(r));
          const row = t.ioRow(clean(r.direction, 10), clean(r.signal, 10), clean(r.moduleName, 40), clean(r.slot, 4), clean(r.channel, 4));
          return `${addr}: ${row}${symbol ? `, ${t.symbol} ${symbol}` : ''}${r.safety === true ? `, ${t.safetyMark}` : ''}`;
        }),
      };
    }
    case 'list_tags': {
      if (unreadable) break;
      if (!items.length) return { section: 'signals', lines: [t.noTags] };
      return {
        section: 'signals',
        lines: [t.tags(items.length) + shown(items.length)],
        list: items
          .filter((g) => ident(g.name))
          .slice(0, MAX_ITEMS)
          .map((g) => {
            const addr = ident(g.address);
            const meta = [addr, clean(g.datatype, 20)].filter(Boolean).join(', ');
            return `${ident(g.name)}${meta ? ` (${meta})` : ''}${g.comment ? `: ${clean(g.comment, 80)}` : ''}`;
          }),
      };
    }
    case 'program_alarms': {
      if (unreadable) break;
      if (!items.length) return { section: 'alarms', lines: [t.noAlarms] };
      return {
        section: 'alarms',
        lines: [t.alarms(items.length) + shown(items.length)],
        list: items.slice(0, MAX_ITEMS).map((a) => {
          const trig = (a.trigger as { label?: unknown } | undefined)?.label;
          const meta = [clean(a.alarmClass, 25), clean(a.source, 10)].filter(Boolean).join(', ');
          return `${clean(a.text, 80)}${meta ? ` (${meta})` : ''}${trig ? `, ${t.trigger} ${clean(trig, 60)}` : ''}`;
        }),
      };
    }
    case 'hardware': {
      if (unreadable) break;
      if (!items.length) return { section: 'hardware', lines: [t.noHardware] };
      return {
        section: 'hardware',
        lines: [t.hardware(items.length) + shown(items.length)],
        list: items.slice(0, MAX_ITEMS).map((h) => {
          const meta = [clean(h.type, 12), clean(h.orderNumber, 30), h.firmware ? `${t.firmware} ${clean(h.firmware, 12)}` : '', h.slot !== undefined ? `${t.slot} ${clean(h.slot, 4)}` : '']
            .filter(Boolean)
            .join(', ');
          return `${clean(h.name, 60)}${meta ? ` (${meta})` : ''}`;
        }),
      };
    }
    case 'hmi_overview': {
      if (unreadable) break;
      if (!items.length) return { section: 'hmi', lines: [t.noHmi] };
      const lines: string[] = [];
      const list: string[] = [];
      for (const d of items) {
        const screens = listOf(d.screens).filter((x) => !String(x.folder ?? '').startsWith('@')); // templates are not screens
        lines.push(t.hmi(clean(d.name, 40), clean(d.deviceType, 40), screens.length, clean(d.startScreen, 40)));
        for (const sc of screens.slice(0, MAX_ITEMS)) list.push(t.screen(clean(sc.name, 50), clean(sc.number, 6), clean(sc.folder, 30), clean(sc.itemCount ?? 0, 6)));
      }
      return { section: 'hmi', lines, list };
    }
    case 'loop_checks': {
      if (unreadable) break;
      if (!items.length) return { section: 'loops', lines: [t.noLoops] };
      return {
        section: 'loops',
        lines: [t.loops(items.length)],
        list: items.slice(0, MAX_ITEMS).map((c) => {
          const n = (c.counts ?? {}) as { ok?: unknown; total?: unknown };
          return t.loop(clean(c.title, 60), clean(c.status, 15), clean(n.ok ?? 0, 6), clean(n.total ?? 0, 6));
        }),
      };
    }
  }
  return { section: 'other', lines: [t.read(clean(s.title, 60))] };
}

const ORDER: Section[] = ['overview', 'signals', 'alarms', 'hmi', 'hardware', 'loops', 'logbook', 'documents', 'other'];

/** An answer (chat) or a document (draft) that passes the source check by construction. */
export function compose(sources: Src[], lang: Lang, asDocument: boolean, title: string): string {
  const t = L[lang];
  const out: string[] = [];
  if (asDocument) out.push(`# ${clean(title, 120) || t.heading}`, '', `## ${t.heading}`);
  else out.push(`### ${t.heading}`);
  if (!sources.length) {
    out.push('', `${t.failed}.`);
    return out.join('\n');
  }
  const facts = sources.map((s) => {
    const f = factsOf(s, lang);
    const cut = /\n\[cut: first (\d+) of (\d+) items/.exec(s.text);
    if (cut) f.lines.push(t.cut(cut[1]!, cut[2]!));
    return { s, f };
  });
  for (const section of ORDER) {
    const here = facts.filter((x) => x.f.section === section);
    if (!here.length) continue;
    out.push('', asDocument ? `## ${t.sections[section]}` : `**${t.sections[section]}**`, '');
    for (const { s, f } of here) {
      for (const line of f.lines) out.push(`${line} [${s.id}].`);
      if (f.list?.length) {
        out.push('');
        for (const item of f.list) out.push(`- ${item} [${s.id}]`);
        out.push('');
      }
    }
  }
  out.push('', t.safety);
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}

/** A value of the given JSON schema with empty defaults (no flags, no paragraphs ...). */
function emptyOf(schema: Record<string, unknown>): unknown {
  if (Array.isArray(schema.enum)) return schema.enum[0];
  switch (schema.type) {
    case 'object': {
      const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
      return Object.fromEntries(Object.entries(props).map(([k, v]) => [k, emptyOf(v)]));
    }
    case 'array':
      return [];
    case 'boolean':
      return false;
    case 'number':
    case 'integer':
      return 0;
    default:
      return '';
  }
}

const NONE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const reply = (content: Block[], stopReason: string): ProviderResponse => ({ content, stopReason, model: DEMO_MODEL, usage: { ...NONE } });
const text = (s: string) => ({ type: 'text', text: s, citations: null }) as Block;

export class DemoProvider implements AssistantProvider {
  readonly description = {
    provider: 'Built-in test model (no AI; for trying the app, not for real work)',
    model: DEMO_MODEL,
    endpoint: 'none: runs inside this server',
    region: 'this server',
  };
  private calls = 0;

  async complete(req: ProviderRequest): Promise<ProviderResponse> {
    if (req.jsonSchema) return this.structured(req);
    // this turn = everything after the last user message that carries the question (it starts with <context>)
    let start = -1;
    req.messages.forEach((m, i) => {
      if (m.role === 'user' && textOf(m).startsWith('<context>')) start = i;
    });
    const turn = start < 0 ? req.messages : req.messages.slice(start);
    const question = start < 0 ? '' : textOf(req.messages[start]!);
    const lang = languageOf(question);
    const asDocument = /Document title:|Dokumentets titel:/.test(question);
    const title = /(?:Document title|Dokumentets titel): (.*)/.exec(question)?.[1] ?? '';
    const asked = turn.some((m) => m.role === 'assistant' && Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_use'));

    if (!asked) {
      const allowed = new Set(req.tools.map((t) => t.name));
      const uses = toolCalls(question)
        .filter((w) => allowed.has(w.name))
        .map((w) => ({ type: 'tool_use', id: `demo_${++this.calls}`, name: w.name, input: w.input }) as Block);
      if (uses.length) return reply(uses, 'tool_use');
    }

    // tool results of this turn, matched to the call that produced them
    const callOf = new Map<string, { name: string; input: Record<string, unknown> }>();
    for (const m of turn)
      if (m.role === 'assistant' && Array.isArray(m.content))
        for (const b of m.content) if (b.type === 'tool_use') callOf.set(b.id, { name: b.name, input: (b.input ?? {}) as Record<string, unknown> });
    const sources: Src[] = [];
    for (const m of turn) {
      if (m.role !== 'user' || !Array.isArray(m.content)) continue;
      for (const b of m.content) {
        if (b.type !== 'tool_result' || b.is_error) continue;
        const body = typeof b.content === 'string' ? b.content : (b.content ?? []).map((x) => (x.type === 'text' ? x.text : '')).join('');
        const call = callOf.get(b.tool_use_id);
        for (const s of sourcesIn(body)) sources.push({ ...s, tool: call?.name, input: call?.input });
      }
    }
    return reply([text(compose(sources, lang, asDocument, title))], 'end_turn');
  }

  /** Watchdog (no flags) and maintenance annex (one paragraph per source it was given). */
  private structured(req: ProviderRequest): ProviderResponse {
    const schema = req.jsonSchema!;
    const props = (schema.properties ?? {}) as Record<string, unknown>;
    if ('paragraphs' in props) {
      const prompt = req.messages.map(textOf).join('\n');
      const lang: Lang = /in Swedish/.test(req.system) ? 'sv' : 'en';
      const paragraphs = sourcesIn(prompt)
        .slice(0, 4)
        .map((s) => ({ text: `${L[lang].annex(clean(s.title, 80))}.`, sources: [s.id], safety: false }));
      return reply([text(JSON.stringify({ paragraphs }))], 'end_turn');
    }
    return reply([text(JSON.stringify(emptyOf(schema)))], 'end_turn');
  }
}
