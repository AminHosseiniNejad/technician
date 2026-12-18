/**
 * F9 live input check: the evidence on a loop-check point comes from the gateway's stored samples (not from the
 * tablet), shows in the protocol, and is refused for outputs and stale watch times.
 */
import type { IoPoint, LoopCheck } from '@technician/api-contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup, teardown, type Ctx } from './onlineHelpers.js';

describe('F9 live input check', () => {
  let ctx: Ctx;
  let lc: LoopCheck;
  let input: IoPoint;
  let output: IoPoint;
  let quiet: IoPoint;
  let seq = 0;

  const sample = (key: string, value: unknown, t: Date) =>
    ctx.db.query(
      `INSERT INTO samples (machine_id, gateway_id, seq, key, t, source_time, server_time, value, quality) VALUES ($1,'gw-test',$2,$3,$4,$4,$4,$5::jsonb,'Good')`,
      [ctx.machineId, ++seq, key, t.toISOString(), JSON.stringify(value)],
    );
  const record = (p: IoPoint, body: Record<string, unknown>) =>
    ctx.app.inject({ method: 'PUT', url: `/api/loop-checks/${lc.id}/points/${encodeURIComponent(p.key)}`, headers: { cookie: ctx.tech }, payload: { checkedByName: 'Field', witnessName: 'Panel', ...body } });

  beforeAll(async () => {
    ctx = await setup('tech-f9live-');
    const versions = (await ctx.app.inject({ url: `/api/machines/${ctx.machineId}/versions`, headers: { cookie: ctx.admin } })).json() as { id: string }[];
    const versionId = versions[0]!.id;
    const io = (await ctx.app.inject({ url: `/api/versions/${versionId}/io`, headers: { cookie: ctx.admin } })).json() as IoPoint[];
    const inputs = io.filter((p) => p.direction === 'input' && p.symbol && !p.safety && p.signal === 'digital');
    input = inputs[0]!;
    quiet = inputs[1]!;
    output = io.find((p) => p.direction === 'output' && p.symbol && !p.safety)!;
    expect(input && quiet && output).toBeTruthy();
    const r = await ctx.app.inject({ method: 'POST', url: `/api/machines/${ctx.machineId}/loop-checks`, headers: { cookie: ctx.tech }, payload: { versionId, title: 'Live check' } });
    expect(r.statusCode, r.body).toBe(201);
    lc = r.json();
  });
  afterAll(() => teardown(ctx));

  it('records the change the gateway saw while the point was watched', async () => {
    const now = Date.now();
    await sample(`tag:${input.symbol}`, false, new Date(now - 120_000)); // before the watch: the baseline
    const since = new Date(now - 60_000).toISOString();
    await sample(`tag:${input.symbol}`, true, new Date(now - 30_000));
    await sample(`tag:${input.symbol}`, false, new Date(now - 20_000));
    const r = await record(input, { result: 'ok', liveSince: since });
    expect(r.statusCode, r.body).toBe(200);
    const got = (await ctx.app.inject({ url: `/api/loop-checks/${lc.id}`, headers: { cookie: ctx.tech } })).json() as LoopCheck;
    const ev = got.results.find((x) => x.key === input.key)!.liveEvidence!;
    expect(ev).toMatchObject({ key: `tag:${input.symbol}`, changes: 2, from: false, to: false });
    expect(ev.firstChangeAt).toBe(new Date(now - 30_000).toISOString()); // the PLC time of the first change
  });

  it('records "no change seen" honestly, and refuses outputs and stale watch times', async () => {
    const r = await record(quiet, { result: 'nok', note: 'sensor dead', liveSince: new Date(Date.now() - 10_000).toISOString() });
    expect(r.statusCode, r.body).toBe(200);
    expect((await record(output, { result: 'ok', liveSince: new Date().toISOString() })).statusCode).toBe(400);
    expect((await record(input, { result: 'ok', liveSince: new Date(Date.now() - 3600_000).toISOString() })).statusCode).toBe(400);

    const csv = (await ctx.app.inject({ url: `/api/loop-checks/${lc.id}/protocol.csv`, headers: { cookie: ctx.tech } })).body;
    expect(csv.split('\r\n')[0]).toContain('Live check');
    expect(csv).toMatch(/false -> false at \d\d:\d\d:\d\d UTC \(2 changes\)/);
    expect(csv).toMatch(/no change seen/);
  });
});
