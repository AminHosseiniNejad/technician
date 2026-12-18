/**
 * Built-in test model (TECHNICIAN_AI_PROVIDER=demo): configured from the environment, free, and good enough to walk
 * through the assistant and the AI document flow end to end: its answers and drafts pass the source check.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AiDocumentDraft, AssistantTurn, MachineDocument } from '@technician/api-contract';
import { DemoProvider, DEMO_MODEL, clean, compose } from '../src/assistant/demoProvider.js';
import { aiConfigFromEnv, providerFromConfig } from '../src/assistant/provider.js';
import { costUsd } from '../src/assistant/watchdog.js';
import { checkAnswer } from '../src/assistant/validate.js';
import { setup, teardown, type Ctx } from './onlineHelpers.js';

describe('test model: configuration and text', () => {
  it('is chosen with TECHNICIAN_AI_PROVIDER=demo, needs no key and costs nothing', () => {
    const cfg = aiConfigFromEnv({ TECHNICIAN_AI_PROVIDER: 'demo' });
    expect(cfg).toMatchObject({ provider: 'demo', model: DEMO_MODEL, fallback: false });
    const p = providerFromConfig(cfg)!;
    expect(p).toBeInstanceOf(DemoProvider);
    expect(p.description.provider).toMatch(/no AI/);
    expect(costUsd([{ model: DEMO_MODEL, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }], {})).toBe(0);
  });

  it('keeps record text from breaking sentences, citations or identifiers', () => {
    expect(clean('Pump tripped. Reset `M1` [S9] at %I0.3!')).toBe('Pump tripped, Reset M1 S9 at I0.3');
    const md = compose([{ id: 'S1', title: 'Logbook', tool: 'logbook', text: JSON.stringify([{ title: 'Motor hot. Check fan', type: 'fault', status: 'open', occurredAt: '2026-12-01T10:00:00Z' }]) }], 'en', false, '');
    expect(md).toContain('- Motor hot, Check fan (fault, open, 2026-12-01) [S1]');
    expect(checkAnswer(md, [{ id: 'S1', tool: 'logbook', title: 'Logbook', text: '' }]).problems).toEqual([]);
  });

  it('answers the watchdog with no flags and the annex with one cited paragraph per source', async () => {
    const p = new DemoProvider();
    const judge = await p.complete({ system: 'x', tools: [], messages: [{ role: 'user', content: 'q' }], jsonSchema: { type: 'object', properties: { flags: { type: 'array' } } } });
    expect(JSON.parse((judge.content[0] as { text: string }).text)).toEqual({ flags: [] });
    const annex = await p.complete({
      system: 'You draft one section of the maintenance annex for an industrial machine, in Swedish.',
      tools: [],
      messages: [{ role: 'user', content: [{ type: 'text', text: '<source id="S2" title="Hardware">\n{}\n</source>\n\nSection: Hardware' }] }],
      jsonSchema: { type: 'object', properties: { paragraphs: { type: 'array' } } },
    });
    expect(JSON.parse((annex.content[0] as { text: string }).text)).toEqual({ paragraphs: [{ text: 'Avsnittet bygger på Hardware.', sources: ['S2'], safety: false }] });
  });
});

describe('test model in the app', () => {
  let ctx: Ctx;
  const post = (url: string, cookie: string, payload: object) => ctx.app.inject({ method: 'POST', url, headers: { cookie }, payload });

  beforeAll(async () => {
    ctx = await setup('tech-demoai-', { assistant: new DemoProvider() });
    expect((await ctx.app.inject({ method: 'PUT', url: '/api/admin/assistant', headers: { cookie: ctx.admin }, payload: { enabled: true, acknowledgeDataTransfer: true } })).statusCode).toBe(200);
  });
  afterAll(() => teardown(ctx));

  it('answers questions from the records with every sentence cited', async () => {
    const r = await post('/api/assistant/ask', ctx.tech, { question: 'What do we know about this machine?', machineId: ctx.machineId });
    expect(r.statusCode, r.body).toBe(200);
    const t = r.json() as AssistantTurn;
    expect(t.model).toBe(DEMO_MODEL);
    expect(t.check).toEqual({ ok: true, problems: [] });
    // in the language of the question, even though this user's app language is Swedish
    expect(t.answer).toContain('### Test model: written without AI');
    expect(t.answer).toMatch(/The machine is Pump line S7-1500 \[S\d\]\./);
    expect(t.answer).toMatch(/It has 1 program version, the newest is version 1/);
    expect(t.sources.map((s) => s.tool).sort()).toEqual(['documents', 'hardware', 'logbook', 'loop_checks', 'machine_overview']);
    const sv = (await post('/api/assistant/ask', ctx.tech, { question: 'Vad vet vi om maskinen?', machineId: ctx.machineId })).json() as AssistantTurn;
    expect(sv.answer).toContain('Maskinen är Pump line S7-1500');
  });

  it('reads the records that fit each document kind, and every draft passes the source check', async () => {
    const draft = async (kind: string) => {
      const r = await post(`/api/machines/${ctx.machineId}/document-drafts`, ctx.admin, { kind, language: 'en' });
      expect(r.statusCode, r.body).toBe(201);
      const d = r.json() as AiDocumentDraft;
      expect(d.problems, `${kind}: ${JSON.stringify(d.problems)}`).toEqual([]);
      return d;
    };
    // tools run in parallel: source numbers follow whichever finished first
    const tools = (d: AiDocumentDraft) => d.sources.map((s) => s.tool).sort();
    const signals = await draft('signals');
    expect(tools(signals)).toEqual(['io_list', 'list_tags', 'machine_overview']);
    expect(signals.body).toContain('## Signals and I/O');
    expect(signals.body).toMatch(/The I\/O list has \d+ inputs and \d+ outputs/);
    expect(signals.body).toContain('- `Start_PB` (`%I0.0`, Bool): Start push button [S');
    expect(signals.body).not.toContain('## Logbook');

    const ts = await draft('troubleshooting');
    expect(tools(ts)).toEqual(['logbook', 'machine_overview', 'program_alarms']);
    expect(ts.body).toContain('The logbook has no fault entries');

    const op = await draft('operating');
    expect(tools(op)).toEqual(['hmi_overview', 'list_tags', 'machine_overview']);
    expect(op.body).toContain('HMI_1 is a TP700 Comfort with 3 screens, start screen Start');
    expect(op.body).toContain('- Pump (screen 2, folder Process, 9 items)');

    const mt = await draft('maintenance');
    expect(tools(mt)).toEqual(['documents', 'hardware', 'logbook', 'loop_checks', 'machine_overview']);
    expect(mt.body).toMatch(/- PLC_1 \(cpu, 6ES7515-2AM02-0AB0, firmware V2\.9, slot 1\)/);

    // own instructions: the topic comes from their words
    const own = await post(`/api/machines/${ctx.machineId}/document-drafts`, ctx.admin, { kind: 'custom', language: 'en', title: 'Sensor list', instructions: 'List the sensors and their inputs.' });
    expect(tools(own.json() as AiDocumentDraft)).toEqual(['io_list', 'list_tags', 'machine_overview']);
  });

  it('drafts a document that passes the source check and publishes it marked as AI-generated', async () => {
    const r = await post(`/api/machines/${ctx.machineId}/document-drafts`, ctx.admin, { kind: 'handover', language: 'sv' });
    expect(r.statusCode, r.body).toBe(201);
    const d = r.json() as AiDocumentDraft;
    expect(d.problems).toEqual([]);
    expect(d.costUsd).toBe(0);
    expect(d.body).toMatch(/^# .+\n\n## Testmodell: skrivet utan AI/);
    expect(d.body).toContain('## Loggbok');
    const p = await post(`/api/document-drafts/${d.id}/publish`, ctx.admin, {});
    expect(p.statusCode, p.body).toBe(201);
    expect(p.json() as MachineDocument).toMatchObject({ aiGenerated: true, aiModel: DEMO_MODEL, category: 'handover-report' });
  });
});
