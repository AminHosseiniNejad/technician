/**
 * v0.17 retiring and deleting machines: a retired machine is hidden and read-only; a machine with logbook entries is
 * deleted only after a fresh export of it, the typed name and a reason, and only when the grace period has run out.
 */
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DeletedMachine, Machine, MachineRemoval } from '@technician/api-contract';
import { FileStore } from '../src/fileStore.js';
import { purgeDueMachines } from '../src/machineLifecycle.js';
import { setup, teardown, type Ctx } from './onlineHelpers.js';

describe('machine lifecycle', () => {
  let ctx: Ctx;
  beforeAll(async () => {
    ctx = await setup('tech-mlife-');
  });
  afterAll(() => teardown(ctx));

  const req = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown, cookie = ctx.admin) =>
    ctx.app.inject({ method, url, headers: { cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) });
  const newMachine = async (name: string) => (await req('POST', '/api/machines', { name, serial: 'SN-1' })).json() as Machine;
  const addEntry = (machineId: string, title = 'Checked', cookie = ctx.tech) =>
    req('PUT', `/api/logbook/entries/${randomUUID()}`, { machineId, type: 'note', title, body: 'All fine.', occurredAt: '2026-12-01T06:30:00.000Z', safety: false, links: [] }, cookie);
  const exportZip = async (id: string) => {
    const r = await req('GET', `/api/machines/${id}/export.zip`);
    expect(r.statusCode, r.body).toBe(200);
    const body = r.rawPayload;
    const sha = createHash('sha256').update(body).digest('hex');
    expect(r.headers['x-technician-export-sha256']).toBe(sha);
    return { sha, files: unzipSync(new Uint8Array(body)) };
  };

  it('retires a machine: hidden from the list, read-only, reinstated by an admin', async () => {
    const m = await newMachine('Old press');
    expect((await addEntry(m.id)).statusCode).toBe(201);
    expect((await req('POST', `/api/machines/${m.id}/retire`, { reason: 'Replaced' }, ctx.tech)).statusCode).toBe(403);
    const r = await req('POST', `/api/machines/${m.id}/retire`, { reason: 'Replaced by line 4' });
    expect(r.statusCode, r.body).toBe(200);
    expect((r.json() as Machine).retired).toMatchObject({ byName: 'Admin', reason: 'Replaced by line 4' });

    const list = (await req('GET', '/api/machines')).json() as Machine[];
    expect(list.some((x) => x.id === m.id)).toBe(false);
    const all = (await req('GET', '/api/machines?retired=include')).json() as Machine[];
    expect(all.some((x) => x.id === m.id)).toBe(true);
    const only = (await req('GET', '/api/machines?retired=only')).json() as Machine[];
    expect(only.map((x) => x.id)).toEqual([m.id]);

    // records stay readable, changes are refused
    expect((await req('GET', `/api/machines/${m.id}/logbook`, undefined, ctx.tech)).statusCode).toBe(200);
    const blocked = await addEntry(m.id);
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json()).toMatchObject({ error: 'retired' });
    expect((await req('PATCH', `/api/machines/${m.id}`, { name: 'Renamed' })).statusCode).toBe(409);

    expect((await req('POST', `/api/machines/${m.id}/reinstate`)).statusCode).toBe(200);
    expect((await addEntry(m.id)).statusCode).toBe(201);
    const actions = (await ctx.db.query<{ action: string }>("SELECT action FROM audit_events WHERE object_id = $1 AND action LIKE 'machine.%' ORDER BY seq", [m.id])).rows.map((x) => x.action);
    expect(actions).toEqual(['machine.create', 'machine.retire', 'machine.reinstate']);
  });

  it('exports everything about one machine with a manifest of SHA-256 hashes', async () => {
    const m = await newMachine('Exported');
    const other = await newMachine('Other');
    await addEntry(m.id, 'Belt replaced');
    await addEntry(other.id, 'Not this one');
    expect((await req('GET', `/api/machines/${m.id}/export.zip`, undefined, ctx.tech)).statusCode).toBe(403);
    const { files } = await exportZip(m.id);
    const manifest = JSON.parse(new TextDecoder().decode(files['manifest.json']!)) as { machine: { name: string }; counts: Record<string, number>; files: { path: string; sha256: string }[] };
    expect(manifest.machine.name).toBe('Exported');
    expect(manifest.counts.logbookEntries).toBe(1);
    for (const f of manifest.files) expect(createHash('sha256').update(files[f.path]!).digest('hex'), f.path).toBe(f.sha256);
    const logbook = new TextDecoder().decode(files['logbook.json']!);
    expect(logbook).toContain('Belt replaced');
    expect(logbook).not.toContain('Not this one');
    expect(new TextDecoder().decode(files['logbook.html']!)).toContain('Belt replaced');
    for (const name of ['machine.json', 'annexes.json', 'written-values.json', 'loop-checks.json', 'alarm-log.json', 'audit.json', 'documents/index.json']) expect(files[name], name).toBeDefined();
  });

  it('deletes a machine with logbook entries only after an export, the typed name, a reason and the grace period', async () => {
    const m = await newMachine('To delete');
    await addEntry(m.id);
    const removal = (await req('GET', `/api/machines/${m.id}/removal`)).json() as MachineRemoval;
    expect(removal).toMatchObject({ canRemove: false, exportRequired: true, graceDays: 30 });

    const ask = (body: object, cookie = ctx.admin) => req('POST', `/api/machines/${m.id}/deletion`, body, cookie);
    const reason = 'Machine scrapped after the fire in hall B';
    expect((await ask({ confirmName: 'To delete', reason })).json()).toMatchObject({ error: 'export-required' });

    const first = await exportZip(m.id);
    // records changed after the export: export again
    await addEntry(m.id, 'Late entry');
    expect((await ask({ confirmName: 'To delete', reason, exportSha256: first.sha })).statusCode).toBe(409);
    const { sha } = await exportZip(m.id);

    expect((await ask({ confirmName: 'To delete', reason, exportSha256: sha }, ctx.tech)).statusCode).toBe(403);
    expect((await ask({ confirmName: 'Wrong', reason, exportSha256: sha })).statusCode).toBe(400);
    expect((await ask({ confirmName: 'To delete', reason: 'short', exportSha256: sha })).statusCode).toBe(400);
    expect((await ask({ confirmName: 'To delete', reason, exportSha256: '0'.repeat(64) })).statusCode).toBe(409);

    const ok = await ask({ confirmName: 'To delete', reason, exportSha256: sha });
    expect(ok.statusCode, ok.body).toBe(200);
    const pending = ok.json() as Machine;
    expect(pending.retired).toBeDefined();
    expect(pending.deletion).toMatchObject({ byName: 'Admin', reason, exportSha256: sha });
    expect(new Date(pending.deletion!.dueAt).getTime() - Date.now()).toBeGreaterThan(29 * 86_400_000);
    expect((await ask({ confirmName: 'To delete', reason, exportSha256: sha })).statusCode).toBe(409);
    expect((await req('POST', `/api/machines/${m.id}/reinstate`)).statusCode).toBe(409);

    // cancel and ask again
    const cancelled = (await req('DELETE', `/api/machines/${m.id}/deletion`)).json() as Machine;
    expect(cancelled.deletion).toBeUndefined();
    expect(cancelled.retired).toBeDefined();
    expect((await ask({ confirmName: 'To delete', reason, exportSha256: sha })).statusCode).toBe(200);

    const files = new FileStore(path.join(ctx.dataDir, 'files'));
    expect(await purgeDueMachines(ctx.db, files, Date.now())).toEqual([]);
    expect(await purgeDueMachines(ctx.db, files, Date.now() + 31 * 86_400_000)).toEqual([m.id]);

    expect((await req('GET', `/api/machines/${m.id}`)).statusCode).toBe(404);
    expect((await ctx.db.query('SELECT 1 FROM logbook_entries WHERE machine_id = $1', [m.id])).rows).toHaveLength(0);
    const deleted = (await req('GET', '/api/deleted-machines')).json() as DeletedMachine[];
    expect(deleted.find((d) => d.machineId === m.id)).toMatchObject({ name: 'To delete', requestedByName: 'Admin', reason, exportSha256: sha, counts: { logbookEntries: 2 } });
    const { rows } = await ctx.db.query<{ summary: string; details: { exportSha256: string } }>(
      "SELECT summary, details FROM audit_events WHERE action = 'machine.delete' AND object_id = $1",
      [m.id],
    );
    expect(rows[0]!.summary).toContain('2 logbook entries');
    expect(JSON.stringify(rows[0]!.details)).toContain(sha);
    expect((await req('GET', '/api/audit/verify')).json()).toMatchObject({ ok: true });
  });

  it('deleting a machine without protected records stays immediate and is recorded', async () => {
    const m = await newMachine('Empty one');
    expect((await req('DELETE', `/api/machines/${m.id}`)).statusCode).toBe(204);
    const deleted = (await req('GET', '/api/deleted-machines')).json() as DeletedMachine[];
    expect(deleted.some((d) => d.machineId === m.id)).toBe(true);
  });
});
