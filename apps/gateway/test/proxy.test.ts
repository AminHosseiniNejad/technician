/**
 * v0.22 HTTP proxy for the traffic to Tagzon: settings, bypass rules, and the real uplink through a test proxy to an
 * HTTPS server (CONNECT tunnel, TLS end to end), with and without a proxy login, plus plain-http forwarding.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { bypassesProxy, describeProxy, parseProxyUrl, proxyFor, readProxyFile, resolveProxy } from '../src/proxy.js';
import { redeemPairing } from '../src/setup.js';
import { makeUplink } from '../src/uplink.js';
import { startTestProxy, type TestProxy } from './proxyServer.js';

const CERTS = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../api/test/fixtures/mtls');
const cert = (n: string) => path.join(CERTS, n);

describe('proxy settings', () => {
  it('come from GATEWAY_PROXY, the config file, proxy.json, then HTTPS_PROXY / HTTP_PROXY', () => {
    const env = { HTTPS_PROXY: 'http://env:1', HTTP_PROXY: 'http://plain:2' };
    expect(resolveProxy({ ...env, GATEWAY_PROXY: 'http://gw:3' }, { proxy: 'http://file:4' }, { proxy: 'http://data:5' }).url?.host).toBe('gw:3');
    expect(resolveProxy(env, { proxy: 'http://file:4' }, { proxy: 'http://data:5' }).url?.host).toBe('file:4');
    expect(resolveProxy(env, {}, { proxy: 'http://data:5' }).url?.host).toBe('data:5');
    expect(resolveProxy(env, {}, {}).url?.host).toBe('env:1');
    expect(resolveProxy({ http_proxy: 'http://plain:2' }, {}, {}).url?.host).toBe('plain:2');
    expect(resolveProxy({}, {}, {}).url).toBeUndefined();
  });

  it('"none" switches it off even when HTTPS_PROXY is set; a bare host:port reads as http://', () => {
    expect(resolveProxy({ GATEWAY_PROXY: 'none', HTTPS_PROXY: 'http://env:1' }, {}, {}).url).toBeUndefined();
    expect(parseProxyUrl('proxy.plant.local:8080').href).toBe('http://proxy.plant.local:8080/');
    expect(() => parseProxyUrl('socks5://proxy:1080')).toThrow(/not supported/);
    // a broken setting is reported without its password
    let msg = '';
    try {
      parseProxyUrl('http://svc:secret@proxy:99999');
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toMatch(/^The proxy "http:\/\/\*\*\*@proxy:99999" is not a valid URL/);
    expect(msg).not.toContain('secret');
  });

  it('are shown without the password', () => {
    const p = resolveProxy({ GATEWAY_PROXY: 'http://svc-gw:s%40cret@proxy:8080', NO_PROXY: '.plant.local' }, {}, {});
    expect(describeProxy(p)).toBe('http://svc-gw:***@proxy:8080 (not for: .plant.local)');
    expect(describeProxy({})).toBe('none (direct)');
  });

  it('bypass rules: host, .domain, *.domain, host:port, IPv4 CIDR and *', () => {
    const np = 'localhost, .plant.local *.corp.example 10.0.0.0/8 tagzon.example:8443';
    expect(bypassesProxy('localhost', 443, np)).toBe(true);
    expect(bypassesProxy('hmi.plant.local', 443, np)).toBe(true);
    expect(bypassesProxy('plant.local', 443, np)).toBe(true);
    expect(bypassesProxy('a.b.corp.example', 443, np)).toBe(true);
    expect(bypassesProxy('10.20.30.40', 443, np)).toBe(true);
    expect(bypassesProxy('11.0.0.1', 443, np)).toBe(false);
    expect(bypassesProxy('tagzon.example', 8443, np)).toBe(true);
    expect(bypassesProxy('tagzon.example', 443, np)).toBe(false);
    expect(bypassesProxy('notplant.local', 443, np)).toBe(false);
    expect(bypassesProxy('anything', 443, '*')).toBe(true);
    expect(proxyFor(new URL('https://tagzon.example/x'), { url: new URL('http://p:1'), noProxy: np })?.host).toBe('p:1');
  });

  it('loadConfig reads proxy.json from the data folder, and the environment wins', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'gw-proxy-'));
    try {
      writeFileSync(path.join(dir, 'proxy.json'), JSON.stringify({ proxy: 'http://from-installer:3128', noProxy: '.plant.local' }));
      expect(readProxyFile(dir).proxy).toBe('http://from-installer:3128');
      const cfg = loadConfig({ GATEWAY_DATA_DIR: dir });
      expect(cfg.proxy?.url?.host).toBe('from-installer:3128');
      expect(cfg.proxy?.noProxy).toBe('.plant.local');
      expect(loadConfig({ GATEWAY_DATA_DIR: dir, GATEWAY_PROXY: 'off' }).proxy?.url).toBeUndefined();
      writeFileSync(path.join(dir, 'proxy.json'), '{broken');
      expect(() => loadConfig({ GATEWAY_DATA_DIR: dir })).toThrow(/proxy\.json is not valid JSON/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('uplink through a proxy', () => {
  let https: HttpsServer;
  let http: HttpServer;
  let httpsPort = 0;
  let httpPort = 0;
  let proxy: TestProxy;
  let authProxy: TestProxy;
  let refusing: TestProxy;
  const received: string[] = [];

  const answer = (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      received.push(`${req.url} ${body}`);
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, auth: req.headers.authorization ?? null, proxyAuthLeaked: !!req.headers['proxy-authorization'] }));
    });
  };

  beforeAll(async () => {
    https = createHttpsServer({ cert: readFileSync(cert('server.pem')), key: readFileSync(cert('server.key')) }, answer);
    http = createHttpServer(answer);
    await new Promise<void>((r) => https.listen(0, '127.0.0.1', r));
    await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
    httpsPort = (https.address() as AddressInfo).port;
    httpPort = (http.address() as AddressInfo).port;
    proxy = await startTestProxy();
    authProxy = await startTestProxy({ user: 'svc-gw', password: 'p@ss:word' });
    refusing = await startTestProxy({ refuse: 403 });
  });
  afterAll(async () => {
    await Promise.all([proxy?.close(), authProxy?.close(), refusing?.close()]);
    https?.closeAllConnections();
    http?.closeAllConnections();
    await new Promise((r) => https.close(r));
    await new Promise((r) => http.close(r));
  });

  it('tunnels HTTPS with CONNECT; TLS runs end to end and the server certificate is still checked', async () => {
    const up = makeUplink({ tlsCa: cert('ca.pem'), proxy: { url: new URL(proxy.url) } });
    const r = await up(`https://localhost:${httpsPort}/api/gateway/sync`, '{"a":1}', { authorization: 'Bearer t' }, 5000);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, auth: 'Bearer t' });
    expect(proxy.seen).toContain(`CONNECT localhost:${httpsPort}`);
    expect(received).toContain('/api/gateway/sync {"a":1}');
    // keep-alive: a second request reuses the tunnel
    const before = proxy.seen.length;
    await up(`https://localhost:${httpsPort}/api/gateway/sync`, '{}', {}, 5000);
    expect(proxy.seen.length).toBe(before);
    // without the CA the self-made server certificate is refused, proxy or not
    const noCa = makeUplink({ proxy: { url: new URL(proxy.url) } });
    await expect(noCa(`https://localhost:${httpsPort}/x`, '{}', {}, 5000)).rejects.toThrow(/certificate/i);
  });

  it('logs in to the proxy with the user and password from the proxy URL, and never sends them to Tagzon', async () => {
    const good = makeUplink({ tlsCa: cert('ca.pem'), proxy: { url: new URL(`http://svc-gw:${encodeURIComponent('p@ss:word')}@127.0.0.1:${authProxy.port}`) } });
    const r = await good(`https://localhost:${httpsPort}/ok`, '{}', {}, 5000);
    expect(await r.json()).toMatchObject({ ok: true, proxyAuthLeaked: false });
    const none = makeUplink({ tlsCa: cert('ca.pem'), proxy: { url: new URL(authProxy.url) } });
    await expect(none(`https://localhost:${httpsPort}/x`, '{}', {}, 5000)).rejects.toThrow(/requires a login \(HTTP 407\)/);
    const wrong = makeUplink({ tlsCa: cert('ca.pem'), proxy: { url: new URL(`http://svc-gw:nope@127.0.0.1:${authProxy.port}`) } });
    await expect(wrong(`https://localhost:${httpsPort}/x`, '{}', {}, 5000)).rejects.toThrow(/did not accept the user name and password/);
  });

  it('explains a refusal and an unreachable proxy', async () => {
    const up = makeUplink({ tlsCa: cert('ca.pem'), proxy: { url: new URL(refusing.url) } });
    await expect(up(`https://localhost:${httpsPort}/x`, '{}', {}, 5000)).rejects.toThrow(/does not allow localhost:\d+ \(HTTP 403\): ask IT/);
    const dead = makeUplink({ proxy: { url: new URL('http://127.0.0.1:1') } });
    await expect(dead(`https://localhost:${httpsPort}/x`, '{}', {}, 5000)).rejects.toThrow(/proxy 127\.0\.0\.1:1 cannot be reached/);
  });

  it('goes direct for hosts on the bypass list', async () => {
    const seen = proxy.seen.length;
    const up = makeUplink({ tlsCa: cert('ca.pem'), proxy: { url: new URL(proxy.url), noProxy: 'localhost' } });
    expect((await up(`https://localhost:${httpsPort}/direct`, '{}', {}, 5000)).status).toBe(200);
    expect(proxy.seen.length).toBe(seen);
  });

  it('forwards a plain-http API (development) as an absolute-URI request', async () => {
    const up = makeUplink({ proxy: { url: new URL(proxy.url) } });
    const r = await up(`http://127.0.0.1:${httpPort}/api/gateway/pair`, '{"code":"x"}', { 'content-type': 'application/json' }, 5000);
    expect(r.status).toBe(200);
    expect(proxy.seen).toContain(`POST http://127.0.0.1:${httpPort}/api/gateway/pair`);
  });

  it('pairing uses the same way out, and says what to do when Tagzon cannot be reached', async () => {
    const up = makeUplink({ proxy: { url: new URL('http://127.0.0.1:1') } });
    await expect(redeemPairing('https://tagzon.example', 'tpc_x', 'test', up)).rejects.toThrow(/cannot be reached at https:\/\/tagzon\.example \(proxy 127\.0\.0\.1:1 cannot be reached/);
    await expect(redeemPairing('http://127.0.0.1:1', 'tpc_x', 'test', makeUplink({}), '. If this network ... proxy')).rejects.toThrow(/\. If this network \.\.\. proxy$/);
  });
});
