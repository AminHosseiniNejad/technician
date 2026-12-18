/**
 * v0.15 AI usage and credit: list prices as Anthropic bills them, every model call in the ledger (answers and the
 * watchdog), tokens and cost per answer and per conversation, the admin report with the credit balance and the
 * Console's figures (a fake Usage and Cost API), and a conversation saved to the logbook with its HTML copy.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AiUsageReport, AssistantConversationDetail, AssistantTurn } from '@technician/api-contract';
import type { AssistantProvider, Block, ProviderRequest, ProviderResponse } from '../src/assistant/provider.js';
import { callCost } from '../src/assistant/pricing.js';
import { ConsoleSource, type AnalyticsApi } from '../src/assistant/consoleUsage.js';
import { noteBody, NOTE_MAX } from '../src/assistant/transcript.js';
import { setup, teardown, type Ctx } from './onlineHelpers.js';

const text = (t: string): Block => ({ type: 'text', text: t, citations: null }) as Block;

class FakeProvider implements AssistantProvider {
  readonly description = { provider: 'Fake', model: 'claude-haiku-5-5', endpoint: 'none', region: 'test' };
  answers: string[] = [];
  /** The newest user message of each answering call. */
  asked: string[] = [];
  async complete(req: ProviderRequest): Promise<ProviderResponse> {
    if (!req.jsonSchema) {
      const last = req.messages[req.messages.length - 1];
      const c = last?.content;
      this.asked.push(typeof c === 'string' ? c : JSON.stringify(c));
    }
    // the watchdog's call: structured output, no tools
    if (req.jsonSchema) return { content: [text('{"flags":[]}')], stopReason: 'end_turn', model: 'claude-haiku-5-5', usage: { input: 300, output: 20, cacheRead: 0, cacheWrite: 0 } };
    // a question back passes the source check, so each answer is one model call
    const a = this.answers.shift() ?? 'Which pump do you mean?';
    return { content: [text(a)], stopReason: 'end_turn', model: 'claude-haiku-5-5', usage: { input: 1000, output: 200, cacheRead: 4000, cacheWrite: 2000 } };
  }
}

describe('list prices', () => {
  it('bills cache writes, cache reads, long Haiku prompts, US inference and web search as Anthropic does', () => {
    const env = {};
    // Opus 5.5: $4 in, $20 out, cache read $0.20, 5-minute write 1.25x, 1-hour write 2x
    expect(callCost('claude-opus-5-5', { input: 1e6, output: 1e6, cacheRead: 1e6, cacheWrite: 1e6 }, env)).toBeCloseTo(4 + 20 + 0.2 + 5, 9);
    expect(callCost('claude-opus-5-5', { input: 0, output: 0, cacheRead: 0, cacheWrite: 1e6, cacheWrite1h: 1e6 }, env)).toBeCloseTo(8, 9);
    // Haiku 5.5: up to 100k prompt tokens the low prices, above it the high ones for the whole call
    const short = { input: 50_000, output: 1000, cacheRead: 50_000, cacheWrite: 0 };
    expect(callCost('claude-haiku-5-5', short, env)).toBeCloseTo((50_000 * 0.1 + 1000 * 0.5 + 50_000 * 0.01) / 1e6, 12);
    const long = { input: 8, output: 2532, cacheRead: 52_989, cacheWrite: 54_793 };
    expect(callCost('claude-haiku-5-5', long, env)).toBeCloseTo((8 * 0.5 + 2532 * 2.5 + 52_989 * 0.05 + 54_793 * 0.625) / 1e6, 12);
    // inference_geo "us": 1.1x; web search $10 per 1,000
    expect(callCost('claude-sonnet-5-5', { input: 1e6, output: 0, cacheRead: 0, cacheWrite: 0, geo: 'us' }, env)).toBeCloseTo(2.2, 9);
    expect(callCost('claude-sonnet-5-5', { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, webSearch: 3 }, env)).toBeCloseTo(0.03, 9);
    expect(callCost('some-local-model', { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, env)).toBeNull();
  });
});

describe('Console figures', () => {
  it('sums 31-day spans, converts cents and reports where the data is complete', async () => {
    const calls: { starting_at: string; ending_at: string; api_key_ids?: string[] }[] = [];
    const api: AnalyticsApi = {
      async usage(p) {
        calls.push(p);
        return {
          rows: [{ usage: { uncached_input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 1000, cache_creation: { ephemeral_5m_input_tokens: 50, ephemeral_1h_input_tokens: 5 }, requests: 2 } }],
          refreshedAt: p.ending_at < '2026-12-10' ? '2026-12-18T08:00:00Z' : '2026-12-18T06:00:00Z',
        };
      },
      async cost() {
        return { rows: [{ cost: { amount: '1234.500000' } }], refreshedAt: '2026-12-18T07:00:00Z' };
      },
    };
    const src = new ConsoleSource(api, 'apikey_01X', () => new Date('2026-12-18T12:00:00Z'));
    const t = await src.totals(new Date('2026-10-01T00:30:00Z'), new Date('2026-12-18T12:00:00Z'));
    // 78 days: three spans, each starting on the hour, each filtered by the API key
    expect(calls.map((c) => c.starting_at)).toEqual(['2026-10-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', '2026-12-02T00:00:00.000Z']);
    expect(calls.every((c) => c.api_key_ids?.[0] === 'apikey_01X')).toBe(true);
    expect(t.usage).toEqual({ input: 300, output: 30, cacheRead: 3000, cacheWrite: 165, total: 3495, calls: 6 });
    expect(t.costUsd).toBeCloseTo(37.035, 9); // 3 x 1234.5 cents
    expect(t.until).toBe('2026-12-18T06:00:00Z');
    await expect(src.totals(new Date('2025-06-01T00:00:00Z'), new Date('2025-07-01T00:00:00Z'))).rejects.toThrow(/365 days/);
  });
});

describe('note text', () => {
  const turn = (seq: number, answer: string): AssistantTurn => ({
    conversationId: 'c',
    seq,
    question: `Question text ${seq}`,
    answer,
    sources: [{ id: `S${seq}`, tool: 't', title: `Source ${seq}`, text: '' }],
    consulted: 1,
    check: { ok: true, problems: [] },
    outcome: 'answer',
    model: 'claude-haiku-5-5',
    aiGenerated: true,
    createdAt: '2026-12-18T10:00:00Z',
    flags: [],
  });
  const meta = { machineName: 'M', savedBy: 'Tech One', savedAt: new Date(), url: 'http://x/api/logbook/entries/e/conversation', baseUrl: 'http://x' };

  it('holds every question and answer, the link and all cited sources', () => {
    const body = noteBody([turn(1, 'First answer [S1].'), turn(2, 'Second answer [S2].')], meta);
    expect(body).toContain('Full conversation (2 questions, with sources): http://x/api/logbook/entries/e/conversation');
    expect(body.indexOf('Question 1: Question text 1')).toBeLessThan(body.indexOf('Question 2: Question text 2'));
    expect(body).toContain('First answer [S1].');
    expect(body).toContain('[S1] Source 1');
    expect(body).toContain('[S2] Source 2');
  });

  it('stays within the logbook limit, keeping the newest questions', () => {
    const big = 'x'.repeat(12_000);
    const body = noteBody([turn(1, big), turn(2, big), turn(3, 'Last answer.')], meta);
    expect(body.length).toBeLessThanOrEqual(NOTE_MAX);
    expect(body).toContain('Questions 1 to 1 are left out here for length');
    expect(body).toContain('Last answer.');
  });
});

describe('AI usage in the app', () => {
  let ctx: Ctx;
  const fake = new FakeProvider();
  let consoleCalls = 0;
  const api: AnalyticsApi = {
    async usage() {
      consoleCalls++;
      return { rows: [{ usage: { uncached_input_tokens: 5000, output_tokens: 900, cache_read_input_tokens: 0, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 }, requests: 4 } }], refreshedAt: new Date(Date.now() - 3 * 3600_000).toISOString() };
    },
    async cost() {
      return { rows: [{ cost: { amount: '250.000000' } }], refreshedAt: new Date(Date.now() - 3 * 3600_000).toISOString() };
    },
  };
  const post = (url: string, cookie: string, payload: object) => ctx.app.inject({ method: 'POST', url, headers: { cookie }, payload });
  const put = (url: string, cookie: string, payload: object) => ctx.app.inject({ method: 'PUT', url, headers: { cookie }, payload });
  const get = (url: string, cookie: string) => ctx.app.inject({ url, headers: { cookie } });

  beforeAll(async () => {
    ctx = await setup('tech-ai-usage-', { assistant: fake, aiConsole: new ConsoleSource(api) });
    expect((await put('/api/admin/assistant', ctx.admin, { enabled: true, acknowledgeDataTransfer: true })).statusCode).toBe(200);
    // a site rule, so the watchdog calls the model too
    expect((await put('/api/admin/assistant/watchdog', ctx.admin, { rules: [{ id: 'no-prices', text: 'No questions about prices', enabled: true }] })).statusCode).toBe(200);
  });
  afterAll(() => teardown(ctx));

  let first: AssistantTurn;
  it('records every model call of an answer, the watchdog included, and shows tokens and cost with it', async () => {
    const r = await post('/api/assistant/ask', ctx.tech, { question: 'What does the pump do?', machineId: ctx.machineId });
    expect(r.statusCode, r.body).toBe(200);
    first = r.json() as AssistantTurn;
    // answer call 1000/200/4000/2000 + watchdog 300/20: one turn, two calls
    expect(first.usage).toMatchObject({ input: 1300, output: 220, cacheRead: 4000, cacheWrite: 2000, total: 7520, calls: 2 });
    const expected = (1000 * 0.1 + 200 * 0.5 + 4000 * 0.01 + 2000 * 0.125 + 300 * 0.1 + 20 * 0.5) / 1e6;
    expect(first.usage!.costUsd).toBeCloseTo(expected, 6);
    const rows = (await ctx.db.query<{ feature: string; seq: number; user_id: string }>('SELECT feature, seq, user_id FROM ai_usage ORDER BY feature')).rows;
    expect(rows.map((x) => [x.feature, x.seq])).toEqual([['assistant', 1], ['watchdog', 1]]);
  });

  it("tells the model the app's current language, as a fallback to the question's own", async () => {
    // the profile is Swedish (the default); the app is switched to English in the browser
    const r = await post('/api/assistant/ask', ctx.tech, { question: 'What is the fan?', machineId: ctx.machineId, locale: 'en' });
    expect(r.statusCode, r.body).toBe(200);
    expect(fake.asked.at(-1)).toContain("App language (use only if the question's language is unclear): English");
    await post('/api/assistant/ask', ctx.tech, { question: 'Vad är fläkten?', machineId: ctx.machineId });
    expect(fake.asked.at(-1)).toContain('unclear): Swedish');
    await ctx.db.query("DELETE FROM ai_usage WHERE conversation_id <> $1", [first.conversationId]);
  });

  it('sums the conversation', async () => {
    const r = await post('/api/assistant/ask', ctx.tech, { question: 'And the motor?', conversationId: first.conversationId });
    expect(r.statusCode, r.body).toBe(200);
    const conv = (await get(`/api/assistant/conversations/${first.conversationId}`, ctx.tech)).json() as AssistantConversationDetail;
    expect(conv.items.map((i) => i.usage?.calls)).toEqual([2, 2]);
    expect(conv.usage).toMatchObject({ input: 2600, output: 440, calls: 4 });
  });

  it('reports usage to admins only, by feature, model, user and day, with the Console figures', async () => {
    expect((await get('/api/admin/ai-usage', ctx.tech)).statusCode).toBe(403);
    const rep = (await get('/api/admin/ai-usage', ctx.admin)).json() as AiUsageReport;
    expect(rep.totals).toMatchObject({ input: 2600, output: 440, calls: 4 });
    expect(rep.byFeature.map((f) => [f.feature, f.calls]).sort()).toEqual([['assistant', 2], ['watchdog', 2]]);
    expect(rep.byModel).toEqual([expect.objectContaining({ model: 'claude-haiku-5-5', calls: 4 })]);
    expect(rep.byUser).toEqual([expect.objectContaining({ userName: 'Tech One', calls: 4 })]);
    expect(rep.byDay).toHaveLength(1);
    expect(rep.console).toMatchObject({ configured: true, scope: 'organization', costUsd: 2.5, usage: { input: 5000, output: 900, calls: 4 } });
    expect(rep.console.until).toBeTruthy();
    expect(rep.credit).toBeNull();
    expect((await get('/api/admin/ai-usage?from=2026-12-10&to=2026-12-01', ctx.admin)).statusCode).toBe(400);
  });

  it('keeps the credit balance an admin copied from the Billing page and subtracts what was spent since', async () => {
    expect((await put('/api/admin/ai-credit', ctx.tech, { balanceUsd: 10 })).statusCode).toBe(403);
    expect((await put('/api/admin/ai-credit', ctx.admin, { balanceUsd: -1 })).statusCode).toBe(400);
    expect((await put('/api/admin/ai-credit', ctx.admin, { balanceUsd: 10, asOf: new Date(Date.now() + 3600_000).toISOString() })).statusCode).toBe(400);
    // read a day ago: the Console has data from then up to 3 hours ago ($2.50), this server's calls after that
    const asOf = new Date(Date.now() - 24 * 3600_000).toISOString();
    expect((await put('/api/admin/ai-credit', ctx.admin, { balanceUsd: 10, asOf })).statusCode).toBe(200);
    const rep = (await get('/api/admin/ai-usage', ctx.admin)).json() as AiUsageReport;
    expect(rep.credit).toMatchObject({ balanceUsd: 10, basis: 'console', setBy: 'Admin' });
    const appCost = rep.totals.costUsd!;
    expect(rep.credit!.spentSinceUsd).toBeCloseTo(2.5 + appCost, 6);
    expect(rep.credit!.leftUsd).toBeCloseTo(10 - 2.5 - appCost, 6);
    expect(consoleCalls).toBeGreaterThan(0);
    const audit = (await ctx.db.query<{ action: string }>("SELECT action FROM audit_events WHERE action = 'assistant.credit'")).rows;
    expect(audit).toHaveLength(1);
    expect((await put('/api/admin/ai-credit', ctx.admin, { balanceUsd: null })).statusCode).toBe(200);
    expect(((await get('/api/admin/ai-usage', ctx.admin)).json() as AiUsageReport).credit).toBeNull();
  });

  it('saves the whole conversation to the logbook with a link to its HTML copy', async () => {
    const r = await post(`/api/assistant/conversations/${first.conversationId}/turns/2/logbook`, ctx.tech, {});
    expect(r.statusCode, r.body).toBe(200);
    const { entryId } = r.json() as { entryId: string };
    const e = (await get(`/api/logbook/entries/${entryId}`, ctx.tech)).json();
    expect(e.body).toContain('Question 1: What does the pump do?');
    expect(e.body).toContain('Question 2: And the motor?');
    expect(e.body).toContain(`/api/logbook/entries/${entryId}/conversation`);
    const html = await get(`/api/logbook/entries/${entryId}/conversation`, ctx.admin);
    expect(html.statusCode).toBe(200);
    expect(html.headers['content-type']).toContain('text/html');
    expect(html.headers['content-security-policy']).toContain("default-src 'none'");
    expect(html.body).toContain('What does the pump do?');
    expect(html.body).toContain('And the motor?');
    expect(html.body).toContain('Pump line S7-1500');
    expect(html.body).toMatch(/tokens in/);
    expect((await ctx.db.query('SELECT 1 FROM assistant_transcripts WHERE entry_id = $1', [entryId])).rows).toHaveLength(1);
  });

  it('shows a note saved before v0.15 (no stored copy) from its conversation', async () => {
    const r = await post(`/api/assistant/conversations/${first.conversationId}/turns/1/logbook`, ctx.tech, {});
    const { entryId } = r.json() as { entryId: string };
    await ctx.db.query('DELETE FROM assistant_transcripts WHERE entry_id = $1', [entryId]);
    const html = await get(`/api/logbook/entries/${entryId}/conversation`, ctx.tech);
    expect(html.statusCode).toBe(200);
    expect(html.body).toContain('What does the pump do?');
    expect(html.body).not.toContain('And the motor?'); // only up to the saved answer
    expect(html.body).toContain('saved to the logbook by Tech One');
  });

  it('keeps the conversation page inside the logbook scope, and answers 404 for a plain note', async () => {
    const other = await post('/api/machines', ctx.admin, { name: 'Other line', site: 'Elsewhere' });
    const mk = await post('/api/users', ctx.admin, { username: 's-ai', displayName: 'S', role: 'technician', password: 'scoped-pass-1', scope: { sites: ['elsewhere'], machines: [] } });
    expect(mk.statusCode, mk.body).toBe(201);
    const login = await post('/api/auth/login', '', { username: 's-ai', password: 'scoped-pass-1' });
    const scoped = `tsid=${login.cookies.find((c) => c.name === 'tsid')!.value}`;
    const entryId = (await ctx.db.query<{ entry_id: string }>('SELECT entry_id FROM assistant_transcripts')).rows[0]!.entry_id;
    expect((await get(`/api/logbook/entries/${entryId}/conversation`, scoped)).statusCode).toBe(404);
    const plain = await put(`/api/logbook/entries/${crypto.randomUUID()}`, ctx.tech, { machineId: other.json().id, type: 'note', title: 'Plain', body: 'x' });
    expect(plain.statusCode, plain.body).toBe(201);
    expect((await get(`/api/logbook/entries/${plain.json().id}/conversation`, ctx.admin)).statusCode).toBe(404);
  });
});
