/**
 * v0.14 model choice: an admin offers a set of models and a default; each user picks one per question. The approval
 * names the offered set, so a new set needs the admin's confirmation again.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AssistantStatus } from '@technician/api-contract';
import { DemoProvider } from '../src/assistant/demoProvider.js';
import type { ProviderRequest, ProviderResponse } from '../src/assistant/provider.js';
import { supportsFallback } from '../src/assistant/models.js';
import { setup, teardown, type Ctx } from './onlineHelpers.js';

class ChoiceProvider extends DemoProvider {
  override readonly description = { provider: 'Anthropic (Claude API)', model: 'claude-opus-5-5', endpoint: 'https://api.anthropic.com', region: 'provider default' };
  readonly models = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2'];
  defaultModel = 'claude-opus-5-5';
  readonly seen: (string | undefined)[] = [];
  setDefaultModel(m: string) {
    this.defaultModel = m;
  }
  override async complete(req: ProviderRequest): Promise<ProviderResponse> {
    this.seen.push(req.model);
    return super.complete(req);
  }
}

describe('AI model choice', () => {
  let ctx: Ctx;
  const provider = new ChoiceProvider();
  const put = (payload: object) => ctx.app.inject({ method: 'PUT', url: '/api/admin/assistant', headers: { cookie: ctx.admin }, payload });
  const ask = (payload: object) => ctx.app.inject({ method: 'POST', url: '/api/assistant/ask', headers: { cookie: ctx.tech }, payload });
  const status = async (cookie: string) => (await ctx.app.inject({ url: '/api/assistant/status', headers: { cookie } })).json() as AssistantStatus;

  beforeAll(async () => {
    ctx = await setup('tech-aimodels-', { assistant: provider });
  });
  afterAll(async () => teardown(ctx));

  it('has no refusal fallback for Haiku', () => {
    expect(supportsFallback('claude-haiku-5-5')).toBe(false);
    expect(supportsFallback('claude-sonnet-5-5')).toBe(true);
    expect(supportsFallback('claude-opus-5-5')).toBe(true);
  });

  it('offers only the configured model until an admin chooses a set', async () => {
    const st = await status(ctx.admin);
    expect(st.models?.map((m) => m.id)).toEqual(['claude-opus-5-5']);
    expect(st.defaultModel).toBe('claude-opus-5-5');
    expect(st.catalogue?.map((m) => m.tier)).toEqual(['basic', 'standard', 'premium', 'expert']);
    expect(st.catalogue?.[0]).toMatchObject({ inputUsdPerMTok: 0.1, outputUsdPerMTok: 0.5 });
    expect((await status(ctx.tech)).catalogue).toBeUndefined();
  });

  it('switches on with a chosen set; the approval names it', async () => {
    expect((await put({ enabled: true, acknowledgeDataTransfer: true, models: { offered: ['claude-opus-5-5', 'gpt-x'], default: 'claude-opus-5-5' } })).statusCode).toBe(400);
    expect((await put({ enabled: true, acknowledgeDataTransfer: true, models: { offered: ['claude-haiku-5-5'], default: 'claude-opus-5-5' } })).statusCode).toBe(400);
    const r = await put({ enabled: true, acknowledgeDataTransfer: true, models: { offered: ['claude-opus-5-5', 'claude-haiku-5-5'], default: 'claude-haiku-5-5' } });
    expect(r.statusCode).toBe(200);
    const st = r.json() as AssistantStatus;
    expect(st.enabled).toBe(true);
    expect(st.models?.map((m) => m.id)).toEqual(['claude-haiku-5-5', 'claude-opus-5-5']);
    expect(st.provider?.model).toBe('claude-haiku-5-5, claude-opus-5-5');
    expect(provider.defaultModel).toBe('claude-haiku-5-5');
  });

  it('uses the user’s pick, the default otherwise, and refuses a model not offered', async () => {
    expect((await ask({ question: 'What is this machine?', machineId: ctx.machineId, model: 'claude-fable-5-2' })).statusCode).toBe(400);
    provider.seen.length = 0;
    expect((await ask({ question: 'What is this machine?', machineId: ctx.machineId, model: 'claude-opus-5-5' })).statusCode).toBe(200);
    expect(provider.seen.every((m) => m === 'claude-opus-5-5')).toBe(true);
    provider.seen.length = 0;
    expect((await ask({ question: 'What is this machine?', machineId: ctx.machineId })).statusCode).toBe(200);
    expect(provider.seen.every((m) => m === 'claude-haiku-5-5')).toBe(true);
  });

  it('lists a machine’s conversations only in its assistant tab, with the open version as context', async () => {
    provider.seen.length = 0;
    const r = await ask({ question: 'Which version is this?', machineId: ctx.machineId, versionId: '00000000-0000-0000-0000-000000000000' });
    expect(r.statusCode).toBe(200);
    const list = (url: string) => ctx.app.inject({ url, headers: { cookie: ctx.tech } });
    const all = (await list('/api/assistant/conversations')).json() as { machineId?: string }[];
    const mine = (await list(`/api/assistant/conversations?machineId=${ctx.machineId}`)).json() as { machineId?: string }[];
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((c) => c.machineId === ctx.machineId)).toBe(true);
    expect(all.length).toBeGreaterThanOrEqual(mine.length);
    expect((await list('/api/assistant/conversations?machineId=nope')).statusCode).toBe(400);
    const other = (await list('/api/assistant/conversations?machineId=00000000-0000-0000-0000-000000000000')).json() as unknown[];
    expect(other).toEqual([]);
  });

  it('needs a fresh confirmation for a new set while on, not for a new default', async () => {
    expect((await put({ enabled: true, models: { offered: ['claude-haiku-5-5', 'claude-opus-5-5'], default: 'claude-opus-5-5' } })).statusCode).toBe(200);
    expect((await put({ enabled: true, models: { offered: ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'], default: 'claude-opus-5-5' } })).statusCode).toBe(400);
    const r = await put({ enabled: true, acknowledgeDataTransfer: true, models: { offered: ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'], default: 'claude-sonnet-5-5' } });
    expect((r.json() as AssistantStatus).enabled).toBe(true);
    const { rows } = await ctx.db.query<{ summary: string }>("SELECT summary FROM audit_events WHERE action = 'assistant.models' ORDER BY seq DESC LIMIT 1");
    expect(rows[0]!.summary).toBe('AI models offered: claude-haiku-5-5, claude-sonnet-5-5, claude-opus-5-5 (default claude-sonnet-5-5)');
  });
});
