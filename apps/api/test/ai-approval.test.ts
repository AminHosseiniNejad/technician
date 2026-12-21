/**
 * The AI switch is an approval of one recipient: after the server restarts with another provider, model, endpoint
 * or region, every AI feature is off until an admin approves the new one.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AssistantStatus } from '@tagzon/api-contract';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { DemoProvider } from '../src/assistant/demoProvider.js';
import { sameProvider } from '../src/assistant/approval.js';
import { setup, teardown, type Ctx } from './onlineHelpers.js';

class OtherProvider extends DemoProvider {
  override readonly description = { provider: 'Anthropic (Claude API)', model: 'claude-haiku-5-5', endpoint: 'https://api.anthropic.com', region: 'provider default' };
}

describe('AI approval per provider', () => {
  let ctx: Ctx;
  let other: FastifyInstance | undefined;

  beforeAll(async () => {
    ctx = await setup('tech-aiappr-', { assistant: new DemoProvider() });
  });
  afterAll(async () => {
    await other?.close();
    await teardown(ctx);
  });

  it('compares provider, model, endpoint and region', () => {
    const a = new DemoProvider().description;
    expect(sameProvider(a, { ...a })).toBe(true);
    expect(sameProvider(a, { ...a, model: 'x' })).toBe(false);
    expect(sameProvider(a, { ...a, region: 'eu' })).toBe(false);
    expect(sameProvider(a, null)).toBe(false);
  });

  it('stays off after a provider change until an admin approves the new one', async () => {
    const on = await ctx.app.inject({ method: 'PUT', url: '/api/admin/assistant', headers: { cookie: ctx.admin }, payload: { enabled: true, acknowledgeDataTransfer: true } });
    expect((on.json() as AssistantStatus).enabled).toBe(true);

    // the same database, served with another provider (a restart with new settings)
    other = await buildApp({ ...loadConfig({}), dataDir: ctx.dataDir }, ctx.db, { logger: false, licensing: 'unlimited', assistant: new OtherProvider() });
    const get = (url: string, cookie: string) => other!.inject({ url, headers: { cookie } });
    const post = (url: string, cookie: string, payload: object) => other!.inject({ method: 'POST', url, headers: { cookie }, payload });

    const st = (await get('/api/assistant/status', ctx.admin)).json() as AssistantStatus;
    expect(st.enabled).toBe(false);
    expect(st.provider?.model).toBe('claude-haiku-5-5');
    expect(st.providerChanged).toMatchObject({ model: 'tagzon-demo' });

    // every AI feature refuses
    expect((await post('/api/assistant/ask', ctx.tech, { question: 'What is this machine?', machineId: ctx.machineId })).statusCode).toBe(503);
    expect((await post(`/api/machines/${ctx.machineId}/document-drafts`, ctx.admin, { kind: 'handover' })).statusCode).toBe(503);

    // a fresh approval names the new recipient in the audit log and switches it on again
    const again = await other.inject({ method: 'PUT', url: '/api/admin/assistant', headers: { cookie: ctx.admin }, payload: { enabled: true, acknowledgeDataTransfer: true } });
    const st2 = again.json() as AssistantStatus;
    expect(st2.enabled).toBe(true);
    expect(st2.providerChanged).toBeUndefined();
    const { rows } = await ctx.db.query<{ summary: string }>("SELECT summary FROM audit_events WHERE action = 'assistant.enable' ORDER BY seq DESC LIMIT 1");
    expect(rows[0]!.summary).toContain('claude-haiku-5-5');

    // and the first provider would now need approval in turn
    const back = (await ctx.app.inject({ url: '/api/assistant/status', headers: { cookie: ctx.admin } })).json() as AssistantStatus;
    expect(back.enabled).toBe(false);
    expect(back.providerChanged).toMatchObject({ model: 'claude-haiku-5-5' });
  });
});
