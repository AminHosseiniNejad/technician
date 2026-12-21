/**
 * The gateway's connection to the Tagzon API (S-Edge uplink). Plain fetch by default; with a client certificate
 * configured it uses mutual TLS: the gateway shows its certificate (CN = gateway id) and accepts only an API server
 * certificate from the configured CA. v0.22: with a proxy (see proxy.ts) both run through an HTTP CONNECT tunnel.
 *
 *   tlsCert   GATEWAY_TLS_CERT   client certificate (PEM file)
 *   tlsKey    GATEWAY_TLS_KEY    its private key (PEM file)
 *   tlsCa     GATEWAY_TLS_CA     CA of the API's server certificate (PEM file); default: the system CAs
 *   proxy     GATEWAY_PROXY ...  see proxy.ts
 */
import { readFileSync } from 'node:fs';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { Agent, request, type AgentOptions } from 'node:https';
import { proxyAuthorization, proxyFor, ProxyTunnelAgent, type ProxySettings } from './proxy.js';

export interface UplinkOptions {
  tlsCert?: string;
  tlsKey?: string;
  tlsCa?: string;
  proxy?: ProxySettings;
}

export interface UplinkResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export type Uplink = (url: string, body: string, headers: Record<string, string>, timeoutMs: number) => Promise<UplinkResponse>;

function collect(res: IncomingMessage, resolve: (r: UplinkResponse) => void, reject: (e: Error) => void) {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => {
    const text = Buffer.concat(chunks).toString('utf8');
    const status = res.statusCode ?? 0;
    resolve({ ok: status >= 200 && status < 300, status, json: async () => JSON.parse(text) });
  });
  res.on('error', reject);
}

export function makeUplink(o: UplinkOptions): Uplink {
  const mtls = !!(o.tlsCert || o.tlsKey);
  if (mtls && (!o.tlsCert || !o.tlsKey)) throw new Error('GATEWAY_TLS_CERT and GATEWAY_TLS_KEY must be set together');
  const proxy = o.proxy ?? {};
  if (!mtls && !proxy.url) {
    return async (url, body, headers, timeoutMs) => {
      const r = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(timeoutMs) });
      return { ok: r.ok, status: r.status, json: () => r.json() };
    };
  }
  const tls: AgentOptions = {
    ...(mtls ? { cert: readFileSync(o.tlsCert!), key: readFileSync(o.tlsKey!) } : {}),
    ...(o.tlsCa ? { ca: readFileSync(o.tlsCa) } : {}),
    keepAlive: true,
    minVersion: 'TLSv1.2',
  };
  let direct: Agent | undefined;
  let tunnel: ProxyTunnelAgent | undefined;
  return (url, body, headers, timeoutMs) =>
    new Promise((resolve, reject) => {
      const u = new URL(url);
      const via = proxyFor(u, proxy);
      const hdrs = { ...headers, 'content-length': String(Buffer.byteLength(body)) };
      if (u.protocol === 'http:') {
        if (mtls) return reject(new Error('With a client certificate GATEWAY_API_URL must be https:// (the mTLS port)'));
        // development API over plain http: through the proxy as an absolute-URI request, else direct
        const auth = via && proxyAuthorization(via);
        const req = via
          ? httpRequest({ host: via.hostname, port: Number(via.port || 80), path: u.href, method: 'POST', headers: { ...hdrs, host: u.host, ...(auth ? { 'proxy-authorization': auth } : {}) }, timeout: timeoutMs }, (res) => collect(res, resolve, reject))
          : httpRequest(u, { method: 'POST', headers: hdrs, timeout: timeoutMs }, (res) => collect(res, resolve, reject));
        req.on('timeout', () => req.destroy(new Error('API request timed out')));
        req.on('error', reject);
        return req.end(body);
      }
      if (u.protocol !== 'https:') return reject(new Error(`GATEWAY_API_URL must be https:// (not ${u.protocol})`));
      const agent = via ? (tunnel ??= new ProxyTunnelAgent(via, tls)) : (direct ??= new Agent(tls));
      const req = request(u, { method: 'POST', agent, headers: hdrs, timeout: timeoutMs }, (res) => collect(res, resolve, reject));
      req.on('timeout', () => req.destroy(new Error('API request timed out')));
      req.on('error', reject);
      req.end(body);
    });
}
