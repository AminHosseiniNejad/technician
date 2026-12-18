/**
 * S-Edge mTLS uplink: a second listener only for POST /api/gateway/sync that requires a client certificate from the
 * gateway CA, and binds it to the gateway: the certificate's CN must equal the gatewayId in the request (and the bearer
 * token is still checked by the normal route). With TECHNICIAN_GATEWAY_MTLS=required the plain route refuses gateways.
 *
 *   TECHNICIAN_GATEWAY_MTLS_PORT   e.g. 8443 (off when unset)
 *   TECHNICIAN_GATEWAY_TLS_CERT    server certificate (PEM file) presented to gateways
 *   TECHNICIAN_GATEWAY_TLS_KEY     its private key (PEM file)
 *   TECHNICIAN_GATEWAY_CLIENT_CA   CA (PEM file) that signs gateway certificates, CN = gateway id
 *   TECHNICIAN_GATEWAY_MTLS        "required": refuse /api/gateway/sync on the normal port
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { TLSSocket } from 'node:tls';
import type { FastifyInstance } from 'fastify';

export interface GatewayMtlsConfig {
  port: number;
  host: string;
  cert: string;
  key: string;
  clientCa: string;
  required: boolean;
}

export function gatewayMtlsFromEnv(env: NodeJS.ProcessEnv, host: string): GatewayMtlsConfig | undefined {
  const port = env.TECHNICIAN_GATEWAY_MTLS_PORT;
  if (!port) {
    if (env.TECHNICIAN_GATEWAY_MTLS === 'required') throw new Error('TECHNICIAN_GATEWAY_MTLS=required needs TECHNICIAN_GATEWAY_MTLS_PORT and the certificate files');
    return undefined;
  }
  const file = (name: string) => {
    const p = env[name];
    if (!p) throw new Error(`${name} is required with TECHNICIAN_GATEWAY_MTLS_PORT`);
    return readFileSync(p, 'utf8');
  };
  return {
    port: Number(port),
    host,
    cert: file('TECHNICIAN_GATEWAY_TLS_CERT'),
    key: file('TECHNICIAN_GATEWAY_TLS_KEY'),
    clientCa: file('TECHNICIAN_GATEWAY_CLIENT_CA'),
    required: env.TECHNICIAN_GATEWAY_MTLS === 'required',
  };
}

/** Header the mTLS listener sets on the forwarded request; a per-process secret, so it cannot be sent from outside. */
export const MTLS_HEADER = 'x-technician-gateway-mtls';
export const mtlsSecret = randomBytes(24).toString('hex');

const MAX_BODY = 32 * 1024 * 1024; // same as the route's bodyLimit

export async function startGatewayMtls(app: FastifyInstance, cfg: GatewayMtlsConfig): Promise<{ server: Server; port: number; close: () => Promise<void> }> {
  const server = createServer({ cert: cfg.cert, key: cfg.key, ca: cfg.clientCa, requestCert: true, rejectUnauthorized: true, minVersion: 'TLSv1.2' }, (req, res) => {
    const send = (status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (req.method !== 'POST' || req.url !== '/api/gateway/sync') return send(404, { error: 'not-found', message: 'Only the gateway sync is served here' });
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) req.destroy();
      else chunks.push(c);
    });
    req.on('end', () => {
      void (async () => {
        const raw = Buffer.concat(chunks);
        const cert = (req.socket as TLSSocket).getPeerCertificate();
        const cn = Array.isArray(cert?.subject?.CN) ? cert.subject.CN[0] : cert?.subject?.CN;
        let gatewayId: unknown;
        try {
          gatewayId = (JSON.parse(raw.toString('utf8')) as { gatewayId?: unknown }).gatewayId;
        } catch {
          return send(400, { error: 'bad-request', message: 'Body is not JSON' });
        }
        if (!cn || cn !== gatewayId) return send(403, { error: 'forbidden', message: `Client certificate CN "${cn ?? ''}" does not match gatewayId` });
        const r = await app.inject({
          method: 'POST',
          url: '/api/gateway/sync',
          headers: { 'content-type': 'application/json', authorization: String(req.headers.authorization ?? ''), [MTLS_HEADER]: mtlsSecret },
          payload: raw,
          remoteAddress: req.socket.remoteAddress,
        });
        res.writeHead(r.statusCode, { 'content-type': String(r.headers['content-type'] ?? 'application/json') }).end(r.rawPayload);
      })().catch((e) => send(500, { error: 'internal', message: (e as Error).message }));
    });
  });
  await new Promise<void>((resolve) => server.listen(cfg.port, cfg.host, resolve));
  return {
    server,
    port: (server.address() as { port: number }).port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
