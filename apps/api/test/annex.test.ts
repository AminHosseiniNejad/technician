/**
 * R4 F6 maintenance annex: fixed tables from the records, AI drafts with sources (scripted provider), people-only
 * sections, the source check gate, four-role review with password signatures, approved copy as a document.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MaintenanceAnnex } from '@technician/api-contract';
import type { AssistantProvider, ProviderRequest, ProviderResponse } from '../src/assistant/provider.js';
import { setup, teardown, type Ctx } from './onlineHelpers.js';

class JsonFake implements AssistantProvider {
  readonly description = { provider: 'Fake', model: 'fake-annex', endpoint: 'none', region: 'test' };
  requests: ProviderRequest[] = [];
  async complete(req: ProviderRequest): Promise<ProviderResponse> {
    this.requests.push(req);
    const q = JSON.stringify(req.messages);
    const paragraphs = q.includes('Section: Controls')
      ? [
          { text: 'Press `Start_PB` to start the conveyor.', sources: ['S2'], safety: false },
          { text: '`Ghost_Tag` resets the line.', sources: ['S2'], safety: false },
        ]
      : q.includes('Section: Interlocks')
        ? [{ text: '`Motor_Run` needs the guard closed.', sources: ['S4'], safety: false }]
        : [];
    return { content: [{ type: 'text', text: JSON.stringify({ paragraphs }), citations: null }] as ProviderResponse['content'], stopReason: 'end_turn', model: 'fake-annex', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } };
  }
}

describe('maintenance annex (F6)', () => {
  let ctx: Ctx;
  const fake = new JsonFake();
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, cookie: string, payload?: object) => ctx.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
  const users: Record<string, string> = {};

  beforeAll(async () => {
    ctx = await setup('tech-annex-', { assistant: fake });
    for (const [u, role] of [['tech2', 'technician'], ['tech3', 'technician'], ['view', 'viewer']] as const) {
      expect((await call('POST', '/api/users', ctx.admin, { username: u, displayName: u, role, password: `${u}-pass-123` })).statusCode).toBe(201);
      const r = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: u, password: `${u}-pass-123` } });
      users[u] = `tsid=${r.cookies.find((c) => c.name === 'tsid')!.value}`;
    }
  });
  afterAll(() => teardown(ctx));

  it('without the AI: fixed tables from the records, empty AI sections, people-only sections', async () => {
    const r = await call('POST', `/api/machines/${ctx.machineId}/annexes`, ctx.tech, { language: 'en' });
    expect(r.statusCode, r.body).toBe(201);
    const a = r.json() as MaintenanceAnnex;
    expect(fake.requests).toHaveLength(0);
    expect(a.aiGenerated).toBe(false);
    const io = a.sections.find((s) => s.id === 'io')!;
    expect(io.table!.rows.some((row) => row[0] === '%Q0.0' && row[1] === 'Motor_Run')).toBe(true);
    expect(a.sections.filter((s) => s.kind === 'manual').map((s) => s.id)).toEqual(['intended', 'misuse', 'residual', 'ppe']);
    expect(a.sections.find((s) => s.id === 'controls')!.note).toContain('AI assistant is off');
    expect((await call('POST', `/api/machines/${ctx.machineId}/annexes`, users.view!, { language: 'en' })).statusCode).toBe(403);
  });

  let annex: MaintenanceAnnex;
  it('with the AI: drafts with sources; the source check and the people-only sections gate the review', async () => {
    expect((await call('PUT', '/api/admin/assistant', ctx.admin, { enabled: true, acknowledgeDataTransfer: true })).statusCode).toBe(200);
    const r = await call('POST', `/api/machines/${ctx.machineId}/annexes`, ctx.tech, { language: 'en' });
    expect(r.statusCode, r.body).toBe(201);
    annex = r.json() as MaintenanceAnnex;
    expect(annex.model).toBe('fake-annex');
    expect(fake.requests[0]!.system).toContain('Never write about intended use');
    expect(fake.requests[0]!.jsonSchema).toBeDefined();
    const controls = annex.sections.find((s) => s.id === 'controls')!;
    expect(controls.paragraphs[0]).toMatchObject({ origin: 'ai', sources: ['S2'] });
    expect(controls.paragraphs[0]!.problems).toBeUndefined();
    expect(controls.paragraphs[1]!.problems?.join()).toContain('Ghost_Tag');
    const inter = annex.sections.find((s) => s.id === 'interlocks')!;
    expect(inter.paragraphs[0]!.safety).toBe(true); // "guard" sets the safety flag

    const submit = () => call('POST', `/api/annexes/${annex.id}/submit`, ctx.tech);
    expect((await submit()).json().message).toContain('Intended use');
    for (const id of ['intended', 'misuse', 'residual', 'ppe']) {
      const e = await call('PUT', `/api/annexes/${annex.id}/sections/${id}`, ctx.tech, { paragraphs: [{ text: `Written by the builder: ${id}.` }] });
      expect(e.statusCode, e.body).toBe(200);
    }
    expect((await call('PUT', `/api/annexes/${annex.id}/sections/io`, ctx.tech, { paragraphs: [{ text: 'x' }] })).statusCode).toBe(400);
    expect((await submit()).json().message).toContain('source check');
    // keep the good AI paragraph, drop the failing one
    const e = await call('PUT', `/api/annexes/${annex.id}/sections/controls`, ctx.tech, { paragraphs: [{ text: controls.paragraphs[0]!.text }] });
    expect((e.json() as MaintenanceAnnex).sections.find((s) => s.id === 'controls')!.paragraphs).toEqual([controls.paragraphs[0]]);
    const s = await submit();
    expect(s.statusCode, s.body).toBe(200);
    annex = s.json() as MaintenanceAnnex;
    expect(annex.status).toBe('in-review');
    expect((await call('PUT', `/api/annexes/${annex.id}/sections/ppe`, ctx.tech, { paragraphs: [{ text: 'y' }] })).statusCode).toBe(409);
  });

  it('four roles sign with their password; the author does not review; approval stores a document', async () => {
    const sign = (cookie: string, role: string, password: string, decision = 'approve') => call('POST', `/api/annexes/${annex.id}/sign`, cookie, { role, decision, password });
    expect((await sign(ctx.tech, 'author', 'wrong')).statusCode).toBe(403);
    expect((await sign(ctx.tech, 'author', 'tech-pass-123')).statusCode).toBe(200);
    expect((await sign(ctx.tech, 'technical', 'tech-pass-123')).statusCode).toBe(409);
    expect((await sign(users.tech2!, 'author', 'tech2-pass-123')).statusCode).toBe(409);
    expect((await sign(users.tech2!, 'approver', 'tech2-pass-123')).statusCode).toBe(403);
    expect((await sign(users.tech2!, 'technical', 'tech2-pass-123')).statusCode).toBe(200);
    expect((await sign(users.tech3!, 'safety', 'tech3-pass-123')).statusCode).toBe(200);
    const done = await sign(ctx.admin, 'approver', 'admin-pass-123');
    expect(done.statusCode, done.body).toBe(200);
    const a = done.json() as MaintenanceAnnex;
    expect(a.status).toBe('approved');
    expect(a.signatures.map((s) => s.role).sort()).toEqual(['approver', 'author', 'safety', 'technical']);
    expect(a.signatures.every((s) => s.contentHash === a.contentHash)).toBe(true);
    const docs = (await call('GET', `/api/machines/${ctx.machineId}/documents`, ctx.tech)).json() as { id: string; contentType: string }[];
    expect(docs.find((d) => d.id === a.documentId)?.contentType).toBe('text/html');

    const html = (await call('GET', `/api/annexes/${a.id}/html`, ctx.tech)).body;
    expect(html).toContain('<meta name="ai-generated" content="partially">');
    expect(html).toContain('<span class="mark">AI</span>');
    expect(html).toContain('APPROVED');
    expect(html).toContain('Written by the builder: ppe.');
    // kept: the machine cannot be deleted while it has annexes
    expect((await ctx.app.inject({ method: 'DELETE', url: `/api/machines/${ctx.machineId}`, headers: { cookie: ctx.admin } })).statusCode).toBe(409);
  });

  it('a rejection reopens the draft for a new round', async () => {
    const r = (await call('POST', `/api/machines/${ctx.machineId}/annexes`, ctx.tech, { language: 'sv' })).json() as MaintenanceAnnex;
    expect(r.sections.find((s) => s.id === 'io')!.title).toBe('I/O-lista');
    for (const id of ['intended', 'misuse', 'residual', 'ppe']) await call('PUT', `/api/annexes/${r.id}/sections/${id}`, ctx.tech, { paragraphs: [{ text: id }] });
    await call('PUT', `/api/annexes/${r.id}/sections/controls`, ctx.tech, { paragraphs: [] });
    expect((await call('POST', `/api/annexes/${r.id}/submit`, ctx.tech)).statusCode).toBe(200);
    expect((await call('POST', `/api/annexes/${r.id}/sign`, users.tech3!, { role: 'safety', decision: 'reject', password: 'tech3-pass-123' })).statusCode).toBe(400);
    const rej = await call('POST', `/api/annexes/${r.id}/sign`, users.tech3!, { role: 'safety', decision: 'reject', comment: 'PPE incomplete', password: 'tech3-pass-123' });
    expect((rej.json() as MaintenanceAnnex).status).toBe('rejected');
    const ed = (await call('PUT', `/api/annexes/${r.id}/sections/ppe`, ctx.tech, { paragraphs: [{ text: 'Gloves and goggles.' }] })).json() as MaintenanceAnnex;
    expect(ed.status).toBe('draft');
    expect(ed.signatures).toEqual([]);
    const list = (await call('GET', `/api/machines/${ctx.machineId}/annexes`, users.view!)).json() as { id: string }[];
    expect(list).toHaveLength(3);
  });
});
