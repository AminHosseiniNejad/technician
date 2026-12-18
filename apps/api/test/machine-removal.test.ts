/**
 * Removing a machine: the check lists what is deleted and what blocks removal; logbook entries keep their machine.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MachineRemoval } from '@technician/api-contract';
import { setup, teardown, type Ctx } from './onlineHelpers.js';

describe('machine removal', () => {
  let ctx: Ctx;
  beforeAll(async () => {
    ctx = await setup('tech-mremove-');
  });
  afterAll(() => teardown(ctx));

  const check = (id: string, cookie = ctx.admin) => ctx.app.inject({ url: `/api/machines/${id}/removal`, headers: { cookie } });
  const remove = (id: string) => ctx.app.inject({ method: 'DELETE', url: `/api/machines/${id}`, headers: { cookie: ctx.admin } });

  it('lists what is deleted, for admins only, and removes the machine', async () => {
    expect((await check(ctx.machineId, ctx.tech)).statusCode).toBe(403);
    const r = (await check(ctx.machineId)).json() as MachineRemoval;
    expect(r).toMatchObject({ canRemove: true, blockers: { logbookEntries: 0, maintenanceAnnexes: 0 }, deletes: { versions: 1, onlineConnection: false } });

    expect((await remove(ctx.machineId)).statusCode).toBe(204);
    expect((await ctx.app.inject({ url: `/api/machines/${ctx.machineId}`, headers: { cookie: ctx.admin } })).statusCode).toBe(404);
    const list = (await ctx.app.inject({ url: '/api/machines', headers: { cookie: ctx.admin } })).json() as { id: string }[];
    expect(list.some((m) => m.id === ctx.machineId)).toBe(false);
    const { rows } = await ctx.db.query<{ summary: string; details: unknown }>("SELECT summary, details FROM audit_events WHERE action = 'machine.delete'");
    expect(rows[0]!.summary).toContain('Pump line S7-1500');
    expect(JSON.stringify(rows[0]!.details)).toContain('"versions":1');
  });

  it('refuses while the machine has logbook entries', async () => {
    const m = (await ctx.app.inject({ method: 'POST', url: '/api/machines', headers: { cookie: ctx.admin }, payload: { name: 'With logbook' } })).json() as { id: string };
    const entry = await ctx.app.inject({
      method: 'PUT',
      url: `/api/logbook/entries/${randomUUID()}`,
      headers: { cookie: ctx.tech },
      payload: { machineId: m.id, type: 'note', title: 'Checked', body: 'All fine.', occurredAt: '2026-12-01T06:30:00.000Z', safety: false, links: [] },
    });
    expect(entry.statusCode, entry.body).toBe(201);
    const r = (await check(m.id)).json() as MachineRemoval;
    expect(r).toMatchObject({ canRemove: false, blockers: { logbookEntries: 1 } });
    expect((await remove(m.id)).statusCode).toBe(409);
  });
});
