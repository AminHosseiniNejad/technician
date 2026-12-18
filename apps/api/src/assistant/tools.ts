/**
 * F11 tool router. Every tool is a GET request to the app's own API, made with the asking user's session: the
 * assistant sees exactly what the user may see (roles, sites, machines) and nothing else, and it has no way to
 * change data or reach a PLC (there are no write tools, and only GET is ever injected).
 *
 * Every tool result becomes a numbered source (S1, S2 ...) that the answer must cite.
 */
import type { FastifyInstance } from 'fastify';
import type { ToolDef } from './provider.js';
import { documentText } from './docText.js';
import { RETRIEVAL_TOOLS } from './retrieval.js';

export interface Source {
  id: string;
  tool: string;
  title: string;
  /** Web app path where a person can check the source. */
  link?: string;
  /** Exactly the text the model saw. */
  text: string;
  /** For plot sources: the chart shown with the answer. */
  chart?: Chart;
}

export interface Chart {
  title: string;
  from: string;
  to: string;
  series: { key: string; label: string; points: { t: string; v: number | null }[] }[];
  markers: { t: string; label: string }[];
}

/** One tool call, for the activity record. */
export interface TraceStep {
  tool: string;
  args: unknown;
  ms: number;
  ok: boolean;
  sourceId?: string;
  error?: string;
}

type ParamType = 'string' | 'integer';
interface Param {
  type: ParamType;
  description: string;
  required?: boolean;
}
interface ToolOutput {
  title: string;
  link?: string;
  data: unknown;
  chart?: Chart;
}
export interface RunCtx {
  get(url: string): Promise<unknown>;
  raw(url: string): Promise<{ body: Buffer; contentType: string; fileName: string }>;
  machineOfVersion(vid: string): Promise<string>;
}
export interface ToolSpec {
  name: string;
  description: string;
  params: Record<string, Param>;
  run(a: Record<string, string>, ctx: RunCtx): Promise<ToolOutput>;
}

export class ToolError extends Error {}

const LIMIT = 14_000;
const enc = encodeURIComponent;
const qs = (o: Record<string, string | number | undefined>) => {
  const p = Object.entries(o).filter(([, v]) => v !== undefined && v !== '');
  return p.length ? '?' + p.map(([k, v]) => `${k}=${enc(String(v))}`).join('&') : '';
};
const like = (q: string | undefined) => {
  const n = q?.trim().toLowerCase();
  return (x: unknown) => !n || JSON.stringify(x).toLowerCase().includes(n);
};
const filterList = (v: unknown, q: string | undefined) => (Array.isArray(v) ? v.filter(like(q)) : v);
const vlink = async (ctx: RunCtx, vid: string, tail = '') => `/machines/${await ctx.machineOfVersion(vid)}/versions/${vid}${tail}`;

const V = { versionId: { type: 'string', description: 'Program version id (from machine_overview or list_versions).', required: true } } as const;
const M = { machineId: { type: 'string', description: 'Machine id (from find_machines).', required: true } } as const;

export const TOOLS: ToolSpec[] = [
  {
    name: 'find_machines',
    description: 'Find machines by name, site, line or serial number. Start here when the user names a machine.',
    params: { query: { type: 'string', description: 'Words to look for; empty lists all machines the user may see.' } },
    run: async (a, ctx) => ({ title: `Machines matching "${a.query ?? ''}"`, link: '/', data: await ctx.get(`/api/machines${qs({ q: a.query })}`) }),
  },
  {
    name: 'machine_overview',
    description: 'One machine: its data, all program versions (newest first, with ids), and whether the CPU still runs the latest uploaded version.',
    params: M,
    run: async (a, ctx) => {
      const machine = await ctx.get(`/api/machines/${enc(a.machineId!)}`);
      const versions = await ctx.get(`/api/machines/${enc(a.machineId!)}/versions`);
      const programStatus = await ctx.get(`/api/machines/${enc(a.machineId!)}/program-status`).catch(() => 'not available');
      return { title: `Machine ${(machine as { name?: string }).name ?? a.machineId}`, link: `/machines/${a.machineId}`, data: { machine, versions, programStatus } };
    },
  },
  {
    name: 'compare_versions',
    description: 'What changed between two program versions of the same machine: added, removed and changed blocks, tags and hardware.',
    params: { versionId: V.versionId, otherVersionId: { type: 'string', description: 'The other (usually older) version id.', required: true } },
    run: async (a, ctx) => ({
      title: `Changes between versions`,
      link: `/machines/${await ctx.machineOfVersion(a.versionId!)}/diff?a=${a.otherVersionId}&b=${a.versionId}`,
      data: await ctx.get(`/api/versions/${enc(a.versionId!)}/diff/${enc(a.otherVersionId!)}`),
    }),
  },
  {
    name: 'search_program',
    description: 'Full-text search in a program version: blocks, tags, comments, alarm texts, HMI items. Use it to resolve the names users say into exact identifiers.',
    params: { ...V, query: { type: 'string', description: 'Text to find.', required: true } },
    run: async (a, ctx) => ({ title: `Search "${a.query}"`, link: await vlink(ctx, a.versionId!), data: await ctx.get(`/api/versions/${enc(a.versionId!)}/search${qs({ q: a.query, limit: 60 })}`) }),
  },
  {
    name: 'list_blocks',
    description: 'All program blocks (OB, FB, FC, DB) of a version with their ids, numbers, languages and titles.',
    params: { ...V, query: { type: 'string', description: 'Optional filter on name or title.' } },
    run: async (a, ctx) => ({ title: 'Program blocks', link: await vlink(ctx, a.versionId!, '/blocks'), data: filterList(await ctx.get(`/api/versions/${enc(a.versionId!)}/blocks`), a.query) }),
  },
  {
    name: 'read_block',
    description: 'The code of one block (SCL/STL text, or LAD/FBD networks as text) with its interface and comments.',
    params: { ...V, blockId: { type: 'string', description: 'Block id from list_blocks or search_program.', required: true } },
    run: async (a, ctx) => {
      const meta = await ctx.get(`/api/versions/${enc(a.versionId!)}/blocks/${enc(a.blockId!)}`);
      const text = await ctx.get(`/api/versions/${enc(a.versionId!)}/blocks/${enc(a.blockId!)}/text`);
      return { title: `Block ${(meta as { name?: string }).name ?? a.blockId}`, link: await vlink(ctx, a.versionId!, `/blocks/${enc(a.blockId!)}`), data: { block: meta, code: text } };
    },
  },
  {
    name: 'cross_reference',
    description: 'Where a tag, DB member or block is written and read in the program (block, network, line, access).',
    params: { ...V, key: { type: 'string', description: 'Item key as returned by search_program, e.g. "tag:Motor_Run".', required: true } },
    run: async (a, ctx) => ({ title: `Cross-reference ${a.key}`, link: await vlink(ctx, a.versionId!), data: await ctx.get(`/api/versions/${enc(a.versionId!)}/xref${qs({ key: a.key })}`) }),
  },
  {
    name: 'explain_signal',
    description: 'Why a signal has its value: the tag card (address, comment, HMI and alarm use) and its condition cone (the writers and the conditions each depends on, a few levels deep). Use for "why does X not start / what sets Y".',
    params: { ...V, key: { type: 'string', description: 'Item key, e.g. "tag:Pump_Start".', required: true } },
    run: async (a, ctx) => {
      const card = await ctx.get(`/api/versions/${enc(a.versionId!)}/tag-card${qs({ key: a.key })}`);
      const cone = await ctx.get(`/api/versions/${enc(a.versionId!)}/cone${qs({ key: a.key, depth: 4 })}`);
      return { title: `Signal ${a.key}`, link: await vlink(ctx, a.versionId!), data: { card, cone } };
    },
  },
  {
    name: 'list_tags',
    description: 'PLC tags of a version (name, address, data type, comment).',
    params: { ...V, query: { type: 'string', description: 'Optional filter on name, address or comment.' } },
    run: async (a, ctx) => ({ title: 'PLC tags', link: await vlink(ctx, a.versionId!), data: filterList(await ctx.get(`/api/versions/${enc(a.versionId!)}/tags`), a.query) }),
  },
  {
    name: 'io_list',
    description: 'The I/O list: inputs and outputs with address, symbol, comment, module and slot.',
    params: { ...V, query: { type: 'string', description: 'Optional filter, e.g. an address, symbol or module.' } },
    run: async (a, ctx) => {
      const io = (await ctx.get(`/api/versions/${enc(a.versionId!)}/io`)) as { rows?: unknown[] } | unknown[];
      const data = Array.isArray(io) ? io.filter(like(a.query)) : io && typeof io === 'object' && Array.isArray(io.rows) ? { ...io, rows: io.rows.filter(like(a.query)) } : io;
      return { title: 'I/O list', link: await vlink(ctx, a.versionId!, '/io'), data };
    },
  },
  {
    name: 'hardware',
    description: 'Hardware configuration of a version: CPU, modules, order numbers, firmware, networks.',
    params: V,
    run: async (a, ctx) => ({ title: 'Hardware', link: await vlink(ctx, a.versionId!, '/hardware'), data: await ctx.get(`/api/versions/${enc(a.versionId!)}/hardware`) }),
  },
  {
    name: 'program_alarms',
    description: 'Alarms defined in the program and on the HMI: number, text, class and trigger tag, with the trigger condition.',
    params: { ...V, query: { type: 'string', description: 'Optional filter on alarm text, number or tag.' } },
    run: async (a, ctx) => ({ title: 'Alarms', link: await vlink(ctx, a.versionId!, '/alarms'), data: filterList(await ctx.get(`/api/versions/${enc(a.versionId!)}/alarm-cards`), a.query) }),
  },
  {
    name: 'hmi_overview',
    description: 'HMI devices and their screens in a version.',
    params: V,
    run: async (a, ctx) => ({ title: 'HMI screens', link: await vlink(ctx, a.versionId!, '/hmi'), data: await ctx.get(`/api/versions/${enc(a.versionId!)}/hmi`) }),
  },
  {
    name: 'hmi_screen',
    description: 'One HMI screen: its items (buttons, fields, lamps), the tags each item shows or sets, and its screen-change buttons.',
    params: { ...V, device: { type: 'string', description: 'HMI device name from hmi_overview.', required: true }, screen: { type: 'string', description: 'Screen name.', required: true } },
    run: async (a, ctx) => ({ title: `HMI screen ${a.screen}`, link: await vlink(ctx, a.versionId!, '/hmi'), data: await ctx.get(`/api/versions/${enc(a.versionId!)}/hmi/${enc(a.device!)}/screens/${enc(a.screen!)}`) }),
  },
  {
    name: 'hmi_usage',
    description: 'On which HMI screens and items a tag is shown or set.',
    params: { ...V, key: { type: 'string', description: 'Item key, e.g. "tag:Motor_Run".', required: true } },
    run: async (a, ctx) => ({ title: `HMI use of ${a.key}`, link: await vlink(ctx, a.versionId!, '/hmi'), data: await ctx.get(`/api/versions/${enc(a.versionId!)}/hmi/usage${qs({ key: a.key })}`) }),
  },
  {
    name: 'logbook',
    description: 'Logbook entries of a machine (faults, fixes, changes, inspections, handovers, notes), newest first.',
    params: {
      ...M,
      query: { type: 'string', description: 'Optional words to find in title and text.' },
      status: { type: 'string', description: 'Optional: open or closed.' },
      type: { type: 'string', description: 'Optional: fault, fix, change, inspection, handover or note.' },
    },
    run: async (a, ctx) => ({ title: 'Logbook', link: `/machines/${a.machineId}/logbook`, data: await ctx.get(`/api/machines/${enc(a.machineId!)}/logbook${qs({ q: a.query, status: a.status, type: a.type, limit: 50 })}`) }),
  },
  {
    name: 'logbook_entry',
    description: 'One logbook entry in full, with its linked program items.',
    params: { entryId: { type: 'string', description: 'Entry id from logbook.', required: true } },
    run: async (a, ctx) => {
      const e = (await ctx.get(`/api/logbook/entries/${enc(a.entryId!)}`)) as { machineId?: string; title?: string };
      return { title: `Logbook: ${e.title ?? a.entryId}`, link: e.machineId ? `/machines/${e.machineId}/logbook/${a.entryId}` : undefined, data: e };
    },
  },
  {
    name: 'documents',
    description: 'Documents stored for a machine (manuals, circuit diagrams, declarations, handover reports) with ids, titles and versions.',
    params: M,
    run: async (a, ctx) => ({ title: 'Documents', link: `/machines/${a.machineId}/documents`, data: await ctx.get(`/api/machines/${enc(a.machineId!)}/documents`) }),
  },
  {
    name: 'read_document',
    description: 'The text of a stored document, in parts of about 12,000 characters. Text files and PDFs with text only.',
    params: {
      documentId: { type: 'string', description: 'Document id from documents.', required: true },
      part: { type: 'integer', description: 'Part number, starting at 1 (default 1).' },
    },
    run: async (a, ctx) => {
      const { body, contentType, fileName } = await ctx.raw(`/api/documents/${enc(a.documentId!)}/file`);
      const d = documentText(body, contentType, fileName);
      const size = 12_000;
      const parts = Math.max(1, Math.ceil(d.text.length / size));
      const part = Math.min(Math.max(Number(a.part) || 1, 1), parts);
      return {
        title: `Document ${fileName || a.documentId}${parts > 1 ? ` (part ${part}/${parts})` : ''}`,
        data: { fileName, part, parts, note: d.note, text: d.text.slice((part - 1) * size, part * size) },
      };
    },
  },
  {
    name: 'lifecycle',
    description: 'Hardware lifecycle of a machine: product status (active, phase-out, discontinued), successors and security advisories that hit its hardware and firmware.',
    params: M,
    run: async (a, ctx) => ({ title: 'Lifecycle', link: `/machines/${a.machineId}/lifecycle`, data: await ctx.get(`/api/machines/${enc(a.machineId!)}/lifecycle`) }),
  },
  {
    name: 'compliance',
    description: "A machine's compliance record (CE, Machinery Regulation, CRA, documents present or missing).",
    params: M,
    run: async (a, ctx) => ({ title: 'Compliance', link: `/machines/${a.machineId}/compliance`, data: await ctx.get(`/api/machines/${enc(a.machineId!)}/compliance`) }),
  },
  {
    name: 'loop_checks',
    description: 'I/O loop checks of a machine and their results (passed, failed, not tested), or one loop check in full.',
    params: { ...M, loopCheckId: { type: 'string', description: 'Optional: one loop check id for its point results.' } },
    run: async (a, ctx) =>
      a.loopCheckId
        ? { title: 'Loop check', link: `/machines/${a.machineId}`, data: await ctx.get(`/api/loop-checks/${enc(a.loopCheckId)}`) }
        : { title: 'Loop checks', link: `/machines/${a.machineId}`, data: await ctx.get(`/api/machines/${enc(a.machineId!)}/loop-checks`) },
  },
  {
    name: 'alarm_history',
    description: 'Analysed alarm logs of a machine (uploaded HMI alarm exports): datasets, or for one dataset its KPIs (most frequent alarms, downtime, chattering).',
    params: { ...M, datasetId: { type: 'string', description: 'Optional: dataset id for its KPIs.' } },
    run: async (a, ctx) =>
      a.datasetId
        ? { title: 'Alarm KPIs', link: `/machines/${a.machineId}/alarms`, data: await ctx.get(`/api/alarm-datasets/${enc(a.datasetId)}/kpis`) }
        : { title: 'Alarm datasets', link: `/machines/${a.machineId}/alarms`, data: await ctx.get(`/api/machines/${enc(a.machineId!)}/alarm-datasets`) },
  },
  {
    name: 'online_status',
    description: 'Online connection of a machine (read-only gateway): state, protocol, last contact. Only machines with the online add-on.',
    params: M,
    run: async (a, ctx) => {
      const cfg = (await ctx.get(`/api/machines/${enc(a.machineId!)}/online`)) as Record<string, unknown>;
      const { gatewayToken: _t, ...safe } = cfg;
      return { title: 'Online status', link: `/machines/${a.machineId}/online`, data: safe };
    },
  },
  {
    name: 'live_values',
    description: 'Current values the gateway last read for some signals, with quality and time.',
    params: { ...M, keys: { type: 'string', description: 'Comma-separated item keys, e.g. "tag:Motor_Run,tag:Level_Raw" (max 20).', required: true } },
    run: async (a, ctx) => ({ title: 'Live values', link: `/machines/${a.machineId}/online`, data: await ctx.get(`/api/machines/${enc(a.machineId!)}/live/snapshot${qs({ keys: a.keys!.split(',').slice(0, 20).join(',') })}`) }),
  },
  {
    name: 'signal_history',
    description: 'Stored values of signals over a time range (sampled by the gateway).',
    params: {
      ...M,
      keys: { type: 'string', description: 'Comma-separated item keys (max 5).', required: true },
      from: { type: 'string', description: 'Start, ISO time (default one hour before "to").' },
      to: { type: 'string', description: 'End, ISO time (default now).' },
    },
    run: async (a, ctx) => ({
      title: `History of ${a.keys}`,
      link: `/machines/${a.machineId}/online`,
      data: await ctx.get(`/api/machines/${enc(a.machineId!)}/samples${qs({ keys: a.keys!.split(',').slice(0, 5).join(','), from: a.from, to: a.to, maxPoints: 300 })}`),
    }),
  },
  {
    name: 'online_events',
    description: 'PLC alarms and diagnostic buffer entries the gateway recorded, newest first, each with a sequence number.',
    params: {
      ...M,
      kind: { type: 'string', description: 'Optional: alarm or diagnostic.' },
      from: { type: 'string', description: 'Optional start, ISO time.' },
      to: { type: 'string', description: 'Optional end, ISO time.' },
    },
    run: async (a, ctx) => ({ title: 'PLC events', link: `/machines/${a.machineId}/online`, data: await ctx.get(`/api/machines/${enc(a.machineId!)}/online/events${qs({ kind: a.kind, from: a.from, to: a.to, limit: 100 })}`) }),
  },
  {
    name: 'alarm_capture',
    description: 'For one recorded PLC alarm: its trigger and condition cone evaluated at the alarm time from the stored samples ("what happened").',
    params: { ...M, seq: { type: 'integer', description: 'Event sequence number from online_events.', required: true } },
    run: async (a, ctx) => ({ title: `Alarm capture #${a.seq}`, link: `/machines/${a.machineId}/online`, data: await ctx.get(`/api/machines/${enc(a.machineId!)}/online/events/${enc(a.seq!)}/capture`) }),
  },
];

TOOLS.push(...RETRIEVAL_TOOLS);

const byName = new Map(TOOLS.map((t) => [t.name, t]));

/** Tool definitions for the model; `only` limits them (unattended runs name the tools they may use). */
export function toolDefs(only?: string[]): ToolDef[] {
  return TOOLS.filter((t) => !only || only.includes(t.name)).map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: {
      type: 'object' as const,
      properties: Object.fromEntries(Object.entries(t.params).map(([k, p]) => [k, { type: p.type, description: p.description }])),
      required: Object.entries(t.params).filter(([, p]) => p.required).map(([k]) => k),
      additionalProperties: false,
    },
  }));
}

/** Arguments the model sent, checked against the tool's parameters (the model's output is untrusted input). */
export function checkArgs(name: string, input: unknown): Record<string, string> {
  const t = byName.get(name);
  if (!t) throw new ToolError(`Unknown tool ${name}.`);
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ToolError('Arguments must be an object.');
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    const p = t.params[k];
    if (!p) throw new ToolError(`Unknown argument ${k}.`);
    if (v === null || v === undefined || v === '') continue;
    if (p.type === 'integer' ? !Number.isInteger(Number(v)) : typeof v !== 'string') throw new ToolError(`${k} must be ${p.type === 'integer' ? 'an integer' : 'a string'}.`);
    const s = String(v);
    if (s.length > 500) throw new ToolError(`${k} is too long.`);
    out[k] = s;
  }
  for (const [k, p] of Object.entries(t.params)) if (p.required && !out[k]) throw new ToolError(`${k} is required.`);
  return out;
}

/** Shortens a result to the model's budget, saying so; arrays are cut, not sampled. */
export function fit(value: unknown, limit = LIMIT): string {
  const s = typeof value === 'string' ? value : JSON.stringify(value);
  if (s.length <= limit) return s;
  if (Array.isArray(value)) {
    let n = value.length;
    while (n > 1 && JSON.stringify(value.slice(0, n)).length > limit - 200) n = Math.floor(n * 0.8);
    return JSON.stringify(value.slice(0, n)) + `\n[cut: first ${n} of ${value.length} items shown; narrow the request (query, time range) to see others]`;
  }
  if (value && typeof value === 'object') {
    const o = { ...(value as Record<string, unknown>) };
    const arrays = Object.entries(o).filter(([, v]) => Array.isArray(v) || (v && typeof v === 'object')).sort((a, b) => JSON.stringify(b[1]).length - JSON.stringify(a[1]).length);
    const [k, big] = arrays[0] ?? [];
    if (k !== undefined) {
      const rest = JSON.stringify({ ...o, [k]: null }).length;
      if (rest < limit - 500) {
        o[k] = '__CUT__';
        return JSON.stringify(o).replace('"__CUT__"', fit(big, limit - rest - 100));
      }
    }
  }
  return s.slice(0, limit) + `\n[cut at ${limit} of ${s.length} characters]`;
}

export interface ToolRunner {
  run(name: string, input: unknown): Promise<{ source?: Source; content: string; isError: boolean }>;
  readonly sources: Source[];
  readonly trace: TraceStep[];
  /** Tool names this runner may use; undefined = all. */
  readonly only?: string[];
}

export const toolNames = () => TOOLS.map((t) => t.name);

/** Runs tools for one user session; sources keep their numbers for the whole conversation. */
export function toolRunner(app: FastifyInstance, cookie: string, sources: Source[] = [], only?: string[]): ToolRunner {
  const trace: TraceStep[] = [];
  const versionMachine = new Map<string, string>();
  const inject = async (url: string) => {
    const r = await app.inject({ method: 'GET', url, headers: { cookie, 'x-technician-assistant': '1' } });
    if (r.statusCode === 404) throw new ToolError('Not found, or not visible to this user.');
    if (r.statusCode >= 400) {
      let msg = r.body;
      try {
        msg = (JSON.parse(r.body) as { message?: string }).message ?? msg;
      } catch {
        /* text */
      }
      throw new ToolError(`Request refused (${r.statusCode}): ${msg.slice(0, 300)}`);
    }
    return r;
  };
  const ctx: RunCtx = {
    get: async (url) => {
      const r = await inject(url);
      const ct = String(r.headers['content-type'] ?? '');
      return ct.includes('json') ? r.json() : r.body;
    },
    raw: async (url) => {
      const r = await inject(url);
      const cd = String(r.headers['content-disposition'] ?? '');
      const fileName = decodeURIComponent(/filename\*=UTF-8''([^;]+)/i.exec(cd)?.[1] ?? '') || /filename="?([^";]+)"?/i.exec(cd)?.[1] || '';
      return { body: r.rawPayload, contentType: String(r.headers['content-type'] ?? '').split(';')[0]!.trim(), fileName };
    },
    machineOfVersion: async (vid) => {
      let m = versionMachine.get(vid);
      if (!m) {
        m = ((await ctx.get(`/api/versions/${enc(vid)}`)) as { machineId: string }).machineId;
        versionMachine.set(vid, m);
      }
      return m;
    },
  };
  return {
    sources,
    trace,
    only,
    async run(name, input) {
      const t0 = Date.now();
      try {
        if (only && !only.includes(name)) throw new ToolError(`Tool ${name} is not allowed in this run.`);
        const args = checkArgs(name, input);
        const out = await byName.get(name)!.run(args, ctx);
        const source: Source = { id: `S${sources.length + 1}`, tool: name, title: out.title, link: out.link, text: fit(out.data), ...(out.chart ? { chart: out.chart } : {}) };
        sources.push(source);
        trace.push({ tool: name, args: input, ms: Date.now() - t0, ok: true, sourceId: source.id });
        return { source, isError: false, content: `<source id="${source.id}" title="${source.title.replace(/"/g, "'")}">\n${source.text}\n</source>` };
      } catch (e) {
        // a tool's own failure goes back to the model as a tool error; the turn goes on
        const msg = e instanceof ToolError ? e.message : `Tool failed: ${(e as Error).message ?? String(e)}`.slice(0, 500);
        trace.push({ tool: name, args: input, ms: Date.now() - t0, ok: false, error: msg });
        return { isError: true, content: msg };
      }
    },
  };
}
