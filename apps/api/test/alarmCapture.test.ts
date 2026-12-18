/**
 * F1 live: the capture around a PLC alarm (samples of trigger and cone from -30 s to +10 s) and the cone evaluated at
 * the alarm time, from stored samples. Also the three-valued evaluator on its own.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { AlarmCapture, AlarmCard, Expr } from '@technician/api-contract';
import { evalBool } from '@technician/analysis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FIXTURES, setup, teardown, type Ctx } from './onlineHelpers.js';

/** multipart with one text field (kind) and one file */
function formWithKind(kind: string, filename: string, data: Buffer) {
  const b = '----capture' + Math.random().toString(16).slice(2);
  const payload = Buffer.concat([
    Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="kind"\r\n\r\n${kind}\r\n`),
    Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: text/csv\r\n\r\n`),
    data,
    Buffer.from(`\r\n--${b}--\r\n`),
  ]);
  return { payload, headers: { 'content-type': `multipart/form-data; boundary=${b}` } };
}

const ref = (key: string, negated = false): Expr => ({ op: 'ref', key, label: key, negated });

describe('three-valued evaluation', () => {
  const v = (m: Record<string, boolean | number>) => (k: string) => m[k];
  it('AND/OR/NOT with unknowns, comparisons, and no guessing for edges and calls', () => {
    const e: Expr = { op: 'and', args: [ref('a'), ref('b', true)] };
    expect(evalBool(e, v({ a: true, b: false }))).toBe(true);
    expect(evalBool(e, v({ a: true, b: true }))).toBe(false);
    expect(evalBool(e, v({ a: true }))).toBeUndefined(); // b unknown
    expect(evalBool(e, v({ a: false }))).toBe(false); // decided by a alone
    expect(evalBool({ op: 'or', args: [ref('a'), ref('b')] }, v({ b: true }))).toBe(true);
    expect(evalBool({ op: 'cmp', cmp: '>', left: ref('lvl'), right: { op: 'const', value: '80.5' } }, v({ lvl: 90 }))).toBe(true);
    expect(evalBool({ op: 'edge', kind: 'pos', arg: ref('a') }, v({ a: true }))).toBeUndefined();
    expect(evalBool({ op: 'call', name: 'TON', args: [] }, v({}))).toBeUndefined();
  });
});

describe('alarm capture', () => {
  let ctx: Ctx;
  let card: AlarmCard;
  let seq = 0;
  const at = Date.now() - 60_000;

  const sample = (key: string, value: unknown, t: number) =>
    ctx.db.query(
      `INSERT INTO samples (machine_id, gateway_id, seq, key, t, source_time, server_time, value, quality) VALUES ($1,'gw-test',$2,$3,$4,$4,$4,$5::jsonb,'Good')`,
      [ctx.machineId, ++seq, key, new Date(t).toISOString(), JSON.stringify(value)],
    );

  beforeAll(async () => {
    ctx = await setup('tech-capture-');
    const versionId = ((await ctx.app.inject({ url: `/api/machines/${ctx.machineId}/versions`, headers: { cookie: ctx.admin } })).json() as { id: string }[])[0]!.id;
    const ds = await ctx.app.inject({ method: 'POST', url: `/api/machines/${ctx.machineId}/alarm-datasets`, headers: { cookie: ctx.admin }, payload: { name: 'HMI alarms', versionId, timezone: 'Europe/Stockholm' } });
    expect(ds.statusCode, ds.body).toBe(201);
    const form = formWithKind('hmi-alarms', 'hmi-alarms.csv', fs.readFileSync(path.join(FIXTURES, 'alarms/demo/hmi-alarms.csv')));
    const up = await ctx.app.inject({ method: 'POST', url: `/api/alarm-datasets/${ds.json().id}/files`, headers: { cookie: ctx.admin, ...form.headers }, payload: form.payload });
    expect(up.statusCode, up.body).toBe(201);
    const cards = (await ctx.app.inject({ url: `/api/versions/${versionId}/alarm-cards`, headers: { cookie: ctx.admin } })).json() as AlarmCard[];
    card = cards.find((c) => c.trigger)!;
    expect(card, 'an HMI alarm with a trigger tag').toBeTruthy();
  });
  afterAll(() => teardown(ctx));

  it('shows trigger and cone samples around the alarm and evaluates the cone at the alarm time', async () => {
    const trig = card.trigger!.key;
    await sample(trig, false, at - 40_000); // before the window: the start value
    await sample(trig, true, at); // the alarm
    await ctx.db.query(
      `INSERT INTO plc_events (machine_id, gateway_id, seq, kind, event_id, text, severity, state, source_time, server_time) VALUES ($1,'gw-test',4242,'alarm','ALM-X',$2,800,'raised',$3,$3)`,
      [ctx.machineId, card.text, new Date(at).toISOString()],
    );
    const r = await ctx.app.inject({ url: `/api/machines/${ctx.machineId}/online/events/4242/capture`, headers: { cookie: ctx.tech } });
    expect(r.statusCode, r.body).toBe(200);
    const c = r.json() as AlarmCapture;
    expect(c.alarm).toMatchObject({ id: card.id, trigger: { key: trig } });
    expect(Date.parse(c.to) - Date.parse(c.from)).toBe(40_000);
    const s = c.series.find((x) => x.key === trig)!;
    expect(s.points.map((p) => p.v)).toEqual([false, true]);
    expect(s.points[0]!.t).toBe(c.from); // the start value is drawn from the window start
    expect(c.evaluation).toMatchObject({ key: trig, value: true });
    // cone tags without samples stay null (not invented) and are listed as missing
    for (const x of c.evaluation!.conditions) if (c.evaluation!.missing.includes(x.key)) expect(x.value).toBeNull();
    expect(c.notes.join(' ')).toMatch(/invisible/);
  });

  it('says plainly when an event matches no alarm', async () => {
    await ctx.db.query(
      `INSERT INTO plc_events (machine_id, gateway_id, seq, kind, event_id, text, state, source_time, server_time) VALUES ($1,'gw-test',4243,'alarm','zz','Something else entirely','raised',now(),now())`,
      [ctx.machineId],
    );
    const c = (await ctx.app.inject({ url: `/api/machines/${ctx.machineId}/online/events/4243/capture`, headers: { cookie: ctx.tech } })).json() as AlarmCapture;
    expect(c.alarm).toBeUndefined();
    expect(c.series).toEqual([]);
    expect(c.notes[0]).toMatch(/could not be matched/);
    expect((await ctx.app.inject({ url: `/api/machines/${ctx.machineId}/online/events/999999/capture`, headers: { cookie: ctx.tech } })).statusCode).toBe(404);
  });
});
