/**
 * v0.14 TIA export kit: admins download the helper with a launcher preset for one machine and a fresh upload token
 * that works for that machine's uploads only.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { launcher } from '../src/tiaExportKit.js';
import { setup, teardown, type Ctx } from './onlineHelpers.js';

describe('TIA export kit', () => {
  let ctx: Ctx;
  beforeAll(async () => {
    ctx = await setup('tech-tiakit-');
  });
  afterAll(async () => teardown(ctx));

  it('is for admins only', async () => {
    const r = await ctx.app.inject({ method: 'POST', url: `/api/machines/${ctx.machineId}/tia-export-kit`, headers: { cookie: ctx.tech } });
    expect(r.statusCode).toBe(403);
  });

  it('holds the helper, a preset launcher and a working upload token', async () => {
    const r = await ctx.app.inject({ method: 'POST', url: `/api/machines/${ctx.machineId}/tia-export-kit`, headers: { cookie: ctx.admin } });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('application/zip');
    const files = unzipSync(new Uint8Array(r.rawPayload));
    expect(Object.keys(files).filter((n) => !n.endsWith('/')).sort()).toEqual(['Technician-TIA-export/Export-ToTechnician.ps1', 'Technician-TIA-export/README.txt', 'Technician-TIA-export/Start-TIA-Export.cmd']);
    expect(strFromU8(files['Technician-TIA-export/Export-ToTechnician.ps1']!)).toContain('READ-ONLY GUARANTEE');
    const cmd = strFromU8(files['Technician-TIA-export/Start-TIA-Export.cmd']!);
    expect(cmd).toContain(`-MachineId ${ctx.machineId}`);
    expect(cmd).toContain('-Attach');
    const token = /TECHNICIAN_UPLOAD_TOKEN=(tup_[0-9a-f]{32}_[A-Za-z0-9_-]{43})"/.exec(cmd)?.[1];
    expect(token).toBeTruthy();

    // the token is listed for the machine (so it can be revoked) and authenticates its uploads
    const list = (await ctx.app.inject({ url: `/api/machines/${ctx.machineId}/upload-tokens`, headers: { cookie: ctx.admin } })).json() as { name: string }[];
    expect(list.some((x) => x.name.startsWith('TIA export kit'))).toBe(true);
    const bad = await ctx.app.inject({ method: 'POST', url: `/api/machines/${ctx.machineId}/versions`, headers: { authorization: 'Bearer tup_00000000000000000000000000000000_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' } });
    expect(bad.statusCode).toBe(401);
    const good = await ctx.app.inject({ method: 'POST', url: `/api/machines/${ctx.machineId}/versions`, headers: { authorization: `Bearer ${token}` } });
    expect(good.statusCode).not.toBe(401);
  });

  it('writes only safe values into the launcher', () => {
    const o = { apiUrl: 'http://localhost:3001', machineId: '00000000-0000-0000-0000-000000000000', machineName: 'Line 1 & %x%', token: `tup_${'a'.repeat(32)}_${'b'.repeat(43)}`, createdAt: new Date().toISOString() };
    expect(launcher(o)).toContain('Technician TIA export - Line 1  x');
    expect(() => launcher({ ...o, apiUrl: 'http://x" & calc' })).toThrow();
    expect(() => launcher({ ...o, token: 'tup_x & y' })).toThrow();
  });
});
