/**
 * S-Edge mTLS uplink: the gateway's real uplink code against the API's client-certificate listener. Accepts the
 * gateway's own certificate, refuses another gateway's certificate, a certificate from another CA and no certificate,
 * and (when required) the plain port.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { GatewayStatus, GatewaySync, OnlineConfig } from '@tagzon/api-contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { startGatewayMtls } from '../src/gatewayMtls.js';
import { makeUplink } from '../../gateway/src/uplink.js';
import { startTestProxy } from '../../gateway/test/proxyServer.js';
import { setup, teardown, type Ctx } from './onlineHelpers.js';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/mtls');
const f = (n: string) => path.join(DIR, n);
const status: GatewayStatus = { state: 'connected', missingNodes: [], writableNodes: [], subscribedItems: 0, backlog: 0 };

describe('gateway mTLS uplink', () => {
  let ctx: Ctx;
  let token = '';
  let mtls: Awaited<ReturnType<typeof startGatewayMtls>>;
  const body = (gatewayId = 'gw-test') => JSON.stringify({ gatewayId, gatewayVersion: 'test', status, fromSeq: 1, samples: [], events: [] } satisfies GatewaySync);
  const url = () => `https://localhost:${mtls.port}/api/gateway/sync`;
  const auth = () => ({ 'content-type': 'application/json', authorization: `Bearer ${token}` });

  beforeAll(async () => {
    ctx = await setup('tech-mtls-');
    const put = await ctx.app.inject({ method: 'PUT', url: `/api/machines/${ctx.machineId}/online`, headers: { cookie: ctx.admin }, payload: { enabled: false, endpointUrl: 'opc.tcp://127.0.0.1:4999' } });
    expect(put.statusCode, put.body).toBeLessThan(300);
    const cfg = put.json() as OnlineConfig;
    token = cfg.gatewayToken!;
    await ctx.db.query('UPDATE online_configs SET gateway_id = $1 WHERE machine_id = $2', ['gw-test', ctx.machineId]);
    mtls = await startGatewayMtls(ctx.app, { port: 0, host: '127.0.0.1', cert: readFileSync(f('server.pem'), 'utf8'), key: readFileSync(f('server.key'), 'utf8'), clientCa: readFileSync(f('ca.pem'), 'utf8'), required: false });
  });
  afterAll(async () => {
    await mtls?.close();
    await teardown(ctx);
  });

  it('syncs with the gateway certificate whose CN is the gateway id', async () => {
    const up = makeUplink({ tlsCert: f('gw-test.pem'), tlsKey: f('gw-test.key'), tlsCa: f('ca.pem') });
    const r = await up(url(), body(), auth(), 5000);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ enabled: false });
  });

  it('v0.22: syncs through an HTTP proxy: the client certificate goes end to end through the CONNECT tunnel', async () => {
    const proxy = await startTestProxy();
    try {
      const up = makeUplink({ tlsCert: f('gw-test.pem'), tlsKey: f('gw-test.key'), tlsCa: f('ca.pem'), proxy: { url: new URL(proxy.url) } });
      const r = await up(url(), body(), auth(), 5000);
      expect(r.status).toBe(200);
      expect(proxy.seen).toEqual([`CONNECT localhost:${mtls.port}`]);
      const other = makeUplink({ tlsCert: f('gw-other.pem'), tlsKey: f('gw-other.key'), tlsCa: f('ca.pem'), proxy: { url: new URL(proxy.url) } });
      expect((await other(url(), body(), auth(), 5000)).status).toBe(403);
    } finally {
      await proxy.close();
    }
  });

  it("refuses another gateway's certificate, a certificate from another CA, and no certificate", async () => {
    const other = makeUplink({ tlsCert: f('gw-other.pem'), tlsKey: f('gw-other.key'), tlsCa: f('ca.pem') });
    expect((await other(url(), body(), auth(), 5000)).status).toBe(403);
    const rogue = makeUplink({ tlsCert: f('rogue.pem'), tlsKey: f('rogue.key'), tlsCa: f('ca.pem') });
    await expect(rogue(url(), body(), auth(), 5000)).rejects.toThrow();
    await expect(fetch(url(), { method: 'POST', body: body() })).rejects.toThrow(); // no client cert (and an untrusted server CA for fetch)
  });

  it('when required, the plain port refuses gateways while the mTLS port still works', async () => {
    const before = ctx.app.inject({ method: 'POST', url: '/api/gateway/sync', headers: auth(), payload: body() });
    expect((await before).statusCode).toBe(200);
    // flip the switch on the running app's config object
    const config = (ctx.app as unknown as { tagzonConfig?: { gatewayMtls?: { required: boolean } } }).tagzonConfig;
    expect(config, 'buildApp exposes its config for this test').toBeTruthy();
    config!.gatewayMtls = { required: true } as never;
    try {
      expect((await ctx.app.inject({ method: 'POST', url: '/api/gateway/sync', headers: auth(), payload: body() })).statusCode).toBe(403);
      const up = makeUplink({ tlsCert: f('gw-test.pem'), tlsKey: f('gw-test.key'), tlsCa: f('ca.pem') });
      expect((await up(url(), body(), auth(), 5000)).status).toBe(200);
    } finally {
      config!.gatewayMtls = undefined;
    }
  });
});
