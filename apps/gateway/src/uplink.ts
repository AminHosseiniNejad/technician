/**
 * The gateway's connection to the Technician API (S-Edge uplink). Plain fetch by default; with a client certificate
 * configured it uses mutual TLS: the gateway shows its certificate (CN = gateway id) and accepts only an API server
 * certificate from the configured CA.
 *
 *   tlsCert   GATEWAY_TLS_CERT   client certificate (PEM file)
 *   tlsKey    GATEWAY_TLS_KEY    its private key (PEM file)
 *   tlsCa     GATEWAY_TLS_CA     CA of the API's server certificate (PEM file); default: the system CAs
 */
import { readFileSync } from 'node:fs';
import { Agent, request } from 'node:https';

export interface UplinkOptions {
  tlsCert?: string;
  tlsKey?: string;
  tlsCa?: string;
}

export interface UplinkResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export type Uplink = (url: string, body: string, headers: Record<string, string>, timeoutMs: number) => Promise<UplinkResponse>;

export function makeUplink(o: UplinkOptions): Uplink {
  if (!o.tlsCert && !o.tlsKey) {
    return async (url, body, headers, timeoutMs) => {
      const r = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(timeoutMs) });
      return { ok: r.ok, status: r.status, json: () => r.json() };
    };
  }
  if (!o.tlsCert || !o.tlsKey) throw new Error('GATEWAY_TLS_CERT and GATEWAY_TLS_KEY must be set together');
  const agent = new Agent({
    cert: readFileSync(o.tlsCert),
    key: readFileSync(o.tlsKey),
    ...(o.tlsCa ? { ca: readFileSync(o.tlsCa) } : {}),
    keepAlive: true,
    minVersion: 'TLSv1.2',
  });
  return (url, body, headers, timeoutMs) =>
    new Promise((resolve, reject) => {
      const u = new URL(url);
      if (u.protocol !== 'https:') return reject(new Error('With a client certificate GATEWAY_API_URL must be https:// (the mTLS port)'));
      const req = request(u, { method: 'POST', agent, headers: { ...headers, 'content-length': String(Buffer.byteLength(body)) }, timeout: timeoutMs }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          const status = res.statusCode ?? 0;
          resolve({ ok: status >= 200 && status < 300, status, json: async () => JSON.parse(text) });
        });
        res.on('error', reject);
      });
      req.on('timeout', () => req.destroy(new Error('API request timed out')));
      req.on('error', reject);
      req.end(body);
    });
}
