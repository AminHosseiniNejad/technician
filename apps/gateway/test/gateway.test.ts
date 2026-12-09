import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { request } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startPlcSim, type PlcSim } from '../../plcsim/src/server.js';
import { startStatusUi } from '../src/statusUi.js';
import type { Gateway } from '../src/gateway.js';
import { FakeApi, TEST_PKI, freePort, makeGateway, sleep, waitFor } from './helpers.js';

const N = (s: string) => `ns=3;s=${s}`;
const LEVEL = { nodeId: N('"Level_Raw"'), key: 'tag:Level_Raw' };
const MOTOR = { nodeId: N('"Motor_Run"'), key: 'tag:Motor_Run' };
const DBRUN = { nodeId: N('"Plant_Data"."Conveyor"."Running"'), key: 'db:Plant_Data.Conveyor.Running' };

describe('gateway against plcsim', () => {
  let sim: PlcSim;
  const running: { gw: Gateway; api: FakeApi }[] = [];

  beforeAll(async () => {
    // Motor_Run writable on purpose (PLCSIM_WRITABLE) to test the warning; fast ticks for events
    sim = await startPlcSim({ port: await freePort(), pkiDir: join(TEST_PKI, 'server'), password: 'pw-test', writable: ['Motor_Run'], tickMs: 20 });
  }, 60_000);

  afterAll(async () => {
    for (const r of running) {
      await r.gw.stop();
      await r.api.stop();
    }
    await sim?.stop();
  });

  async function setup(nodes = [LEVEL, MOTOR, DBRUN], approve = true) {
    const api = await new FakeApi({
      endpointUrl: sim.endpointUrl,
      username: 'technician-ro',
      samplingMs: 100,
      approvedThumbprint: approve ? sim.thumbprint : undefined,
      nodes,
      enabled: true,
    }).start();
    const gw = makeGateway(api);
    running.push({ gw, api });
    gw.start();
    return { api, gw };
  }

  it('pins the server certificate: no values before approval, values after', async () => {
    const { api } = await setup([LEVEL], false);
    const cert = await waitFor(() => api.last?.status.serverCertificate, 15_000, 'certificate in status');
    expect(cert.thumbprint).toBe(sim.thumbprint);
    expect(cert.approved).toBe(false);
    expect(cert.subject).toBeTruthy();
    expect(api.last!.status.certificateExpiresSoon).toBe(false);
    await sleep(1200);
    expect(api.samples.length).toBe(0);
    expect(api.last!.status.subscribedItems).toBe(0);

    // a different thumbprint is not enough
    api.instructions.approvedThumbprint = 'deadbeef';
    await sleep(800);
    expect(api.samples.length).toBe(0);

    api.instructions.approvedThumbprint = cert.thumbprint;
    await waitFor(() => api.samples.length > 0, 15_000, 'samples after approval');
    expect(api.last!.status.serverCertificate?.approved || api.syncs.some((s) => s.status.serverCertificate?.approved)).toBe(true);
  });

  it('subscription delivers Good samples, reports missing and writable nodes', async () => {
    const bogus = { nodeId: N('"No_Such_Tag"'), key: 'tag:No_Such_Tag' };
    const { api } = await setup([LEVEL, MOTOR, DBRUN, bogus]);
    await waitFor(() => api.samples.filter((s) => s.key === 'tag:Level_Raw').length >= 3, 15_000, 'Level_Raw samples');
    const s = api.samples.find((x) => x.key === 'tag:Level_Raw')!;
    expect(s.quality).toBe('Good');
    expect(typeof s.value).toBe('number');
    expect(s.sourceTime).toBeTruthy();
    expect(api.samples.some((x) => x.key === 'db:Plant_Data.Conveyor.Running' && typeof x.value === 'boolean')).toBe(true);
    await waitFor(() => api.last?.status.state === 'connected' && api.last.status.missingNodes.length, 10_000, 'status');
    const st = api.last!.status;
    expect(st.missingNodes).toEqual([bogus.nodeId]);
    expect(st.writableNodes).toEqual([MOTOR.nodeId]);
    expect(st.subscribedItems).toBe(3);
    // seq strictly increasing
    const seqs = api.samples.map((x) => x.seq);
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs);
  });

  it('forwards alarm events from the Server object', async () => {
    const { api } = await setup([LEVEL]);
    // motor fault fires at tick 300 (6 s at 20 ms ticks)
    const ev = await waitFor(() => api.events.find((e) => e.id === 'ALM-1001'), 20_000, 'motor fault alarm');
    expect(ev.kind).toBe('alarm');
    expect(ev.state).toBe('raised');
    expect(ev.text).toMatch(/motor fault/i);
    expect(ev.severity).toBe(800);
  }, 30_000);

  it('store-and-forward: buffers during API outage, then delivers everything in order without duplicates', async () => {
    const { api, gw } = await setup([LEVEL]);
    await waitFor(() => api.samples.length >= 2, 15_000, 'first samples');
    api.mode = 503;
    // A sync already in flight when the API goes down may still land: let it settle before counting.
    await sleep(1500);
    const before = api.samples.length;
    await sleep(2000);
    expect(api.samples.length).toBe(before);
    expect(gw.status().backlog).toBeGreaterThan(5);
    const lastBuffered = gw.store.lastSeq;
    api.mode = 'ok';
    await waitFor(() => api.ackSeq >= lastBuffered, 15_000, 'backlog drained');
    expect(api.duplicates).toBe(0);
    // Samples and events share one sequence: together they must be gap-free (nothing lost).
    const seqs = [...api.samples, ...api.events].map((s) => s.seq).sort((x, y) => x - y);
    for (let i = 1; i < seqs.length; i++) expect(seqs[i]).toBe(seqs[i - 1] + 1);
    expect(api.samples.length).toBeGreaterThan(before + 5);
  });

  it('local stop switch: disconnects, keeps nothing new, reports stopped-locally (via the status page)', async () => {
    const { api, gw } = await setup([LEVEL]);
    await waitFor(() => api.samples.length >= 2, 15_000, 'samples');
    const ui = await startStatusUi(gw, 0);
    try {
      const page = await fetch(`http://127.0.0.1:${ui.port}/`).then((r) => r.text());
      expect(page).toContain('Stoppa sändning / Stop sending');
      const r = await fetch(`http://127.0.0.1:${ui.port}/stop`, { method: 'POST' });
      expect(r.ok).toBe(true);
      expect(existsSync(gw.cfg.localStopFile)).toBe(true);
      await waitFor(() => api.last?.status.state === 'stopped-locally', 5000, 'stopped-locally');
      await sleep(300);
      const count = api.samples.length;
      const backlog = gw.status().backlog;
      await sleep(1000);
      expect(api.samples.length).toBe(count);
      expect(gw.status().backlog).toBe(backlog);
      expect(api.last!.status.subscribedItems).toBe(0);
      const snap = (await fetch(`http://127.0.0.1:${ui.port}/status.json`).then((x) => x.json())) as { stoppedLocally: boolean };
      expect(snap.stoppedLocally).toBe(true);
      // foreign Host header refused (DNS rebinding)
      const badStatus = await new Promise<number>((res, rej) => {
        request({ host: '127.0.0.1', port: ui.port, path: '/status.json', headers: { host: 'evil.example' } }, (r) => {
          r.resume();
          res(r.statusCode ?? 0);
        }).on('error', rej).end();
      });
      expect(badStatus).toBe(403);

      await fetch(`http://127.0.0.1:${ui.port}/resume`, { method: 'POST' });
      await waitFor(() => api.samples.length > count, 15_000, 'samples after resume');
    } finally {
      await ui.close();
    }
  });

  it('reduces items and reports overload on Bad_TooManyMonitoredItems', async () => {
    const small = await startPlcSim({ port: await freePort(), pkiDir: join(TEST_PKI, 'server'), password: 'pw-test', maxItems: 3 });
    try {
      const api = await new FakeApi({
        endpointUrl: small.endpointUrl,
        username: 'technician-ro',
        samplingMs: 100,
        approvedThumbprint: small.thumbprint,
        nodes: ['Start_PB', 'Stop_PB', 'Motor_Run', 'Level_Raw', 'Drive_Speed', 'EStop_OK'].map((n) => ({ nodeId: N(`"${n}"`), key: `tag:${n}` })),
        enabled: true,
      }).start();
      const gw = makeGateway(api);
      running.push({ gw, api });
      gw.start();
      await waitFor(() => api.last?.status.overload, 15_000, 'overload');
      expect(api.last!.status.subscribedItems).toBeLessThanOrEqual(3);
      expect(api.last!.status.subscribedItems).toBeGreaterThan(0);
      await gw.stop();
    } finally {
      await small.stop();
    }
  });

  it('disconnects when the admin disables the connection', async () => {
    const { api } = await setup([LEVEL]);
    await waitFor(() => api.last?.status.state === 'connected', 15_000, 'connected');
    api.instructions.enabled = false;
    await waitFor(() => api.last?.status.state === 'disabled', 5000, 'disabled');
    expect(api.last!.status.subscribedItems).toBe(0);
  });
});
