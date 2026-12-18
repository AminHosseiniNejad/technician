/**
 * v0.13 pairing a gateway from the browser: one-time code (admin), redeemed by the gateway for a fresh token.
 * The gateway side (first-run page, saved setup) is tested in apps/gateway/test/setup.test.ts against this API.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GatewayPairing, GatewayPairResult, OnlineConfig } from '@technician/api-contract';
import { setup, teardown, type Ctx } from './onlineHelpers.js';

describe('gateway pairing', () => {
  let c: Ctx;
  let cfg: OnlineConfig;
  const create = (cookie = c.admin) => c.app.inject({ method: 'POST', url: `/api/machines/${c.machineId}/online/pairing`, headers: { cookie } });
  const pair = (code: string, headers: Record<string, string> = {}) => c.app.inject({ method: 'POST', url: '/api/gateway/pair', headers, payload: { code, host: 'GW-PC-01', gatewayVersion: 't' } });
  const sync = (token: string) =>
    c.app.inject({
      method: 'POST',
      url: '/api/gateway/sync',
      headers: { authorization: `Bearer ${token}` },
      payload: { gatewayId: cfg.gatewayId, gatewayVersion: 't', status: { state: 'connecting', missingNodes: [], writableNodes: [], subscribedItems: 0, backlog: 0 }, fromSeq: 1, samples: [], events: [] },
    });

  beforeAll(async () => {
    c = await setup('tech-pair-');
  });
  afterAll(() => teardown(c));

  it('needs an online connection and an admin', async () => {
    expect((await create()).statusCode).toBe(404);
    const r = await c.app.inject({ method: 'PUT', url: `/api/machines/${c.machineId}/online`, headers: { cookie: c.admin }, payload: { enabled: true, protocol: 'webapi', endpointUrl: 'https://10.0.0.5', username: 'reader' } });
    cfg = r.json();
    expect((await create(c.tech)).statusCode).toBe(403);
  });

  it('a code gives the gateway a new token once; the old token stops working', async () => {
    const p = (await create()).json() as GatewayPairing;
    expect(p.code).toMatch(/^tpc_[A-Za-z0-9_-]{27}$/);
    expect(Date.parse(p.expiresAt) - Date.now()).toBeGreaterThan(14 * 60_000);
    const { rows } = await c.db.query<{ code_hash: string }>('SELECT code_hash FROM gateway_pairings');
    expect(JSON.stringify(rows)).not.toContain(p.code); // only the hash is stored

    // a browser session cannot redeem
    expect((await pair(p.code, { cookie: c.admin })).statusCode).toBe(401);
    const r = await pair(p.code);
    expect(r.statusCode, r.body).toBe(200);
    const res = r.json() as GatewayPairResult;
    expect(res).toMatchObject({ gatewayId: cfg.gatewayId, protocol: 'webapi', endpointUrl: 'https://10.0.0.5', username: 'reader' });
    expect((await sync(res.gatewayToken)).statusCode).toBe(200);
    expect((await sync(cfg.gatewayToken!)).statusCode).toBe(401);
    // used: refused the second time, with a plain-language message
    const again = await pair(p.code);
    expect(again.statusCode).toBe(401);
    expect(again.body).toMatch(/already used or expired/);
    const audit = (await c.db.query<{ action: string; summary: string }>("SELECT action, summary FROM audit_events WHERE action LIKE 'online.pair%' ORDER BY at")).rows;
    expect(audit.map((a) => a.action)).toEqual(['online.pairing', 'online.pair']);
    expect(audit[1]!.summary).toContain('GW-PC-01');
  });

  it('a new code replaces an unused one; expired and malformed codes are refused', async () => {
    const first = (await create()).json() as GatewayPairing;
    const second = (await create()).json() as GatewayPairing;
    expect((await pair(first.code)).statusCode).toBe(401);
    await c.db.query("UPDATE gateway_pairings SET expires_at = now() - interval '1 second'");
    expect((await pair(second.code)).statusCode).toBe(401);
    expect((await pair('tpc_short')).statusCode).toBe(401);
    expect((await pair('')).statusCode).toBe(401);
  });
});
