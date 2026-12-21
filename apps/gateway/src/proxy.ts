/**
 * v0.22 HTTP proxy for the gateway's traffic to Tagzon (pairing and sync). Many plant networks reach the internet
 * only through a proxy. PLC traffic (OPC UA, Web API, S7comm) never goes through it: the PLC is on the local network.
 *
 * Where the proxy comes from (first that is set wins):
 *   GATEWAY_PROXY            environment, e.g. http://proxy.plant.local:8080 or http://user:password@proxy:8080
 *   "proxy" in GATEWAY_CONFIG
 *   <dataDir>/proxy.json     { "proxy": "...", "noProxy": "..." }, written by the Windows installer and install.sh
 *   HTTPS_PROXY / https_proxy / HTTP_PROXY / http_proxy   the usual variables
 * "none" (or "off", "direct") switches the proxy off even when HTTPS_PROXY is set.
 * Hosts that bypass the proxy: GATEWAY_NO_PROXY, "noProxy" in the files, else NO_PROXY / no_proxy (comma- or
 * space-separated: host, .domain or *.domain, host:port, an IPv4 address or CIDR, or * for all).
 *
 * How: HTTPS to Tagzon goes through an HTTP CONNECT tunnel, so the proxy sees only the host name and port, never the
 * data; TLS (and the mTLS client certificate) runs end to end with Tagzon through the tunnel. A proxy that breaks
 * TLS open (inspection) must present a certificate the gateway trusts (NODE_EXTRA_CA_CERTS or GATEWAY_TLS_CA),
 * and cannot work with mTLS. A plain http:// API (development only) is sent to the proxy as an absolute-URI request.
 * Proxy authentication: Basic, from the user:password in the proxy URL. Not supported: PAC files / WPAD
 * auto-detection and NTLM/Kerberos ("integrated Windows") proxy logins.
 */
import { existsSync, readFileSync } from 'node:fs';
import { Agent as HttpsAgent, type AgentOptions, type RequestOptions } from 'node:https';
import type { Duplex } from 'node:stream';
import { isIP, connect as netConnect, type Socket } from 'node:net';
import { join } from 'node:path';
import { connect as tlsConnect, type ConnectionOptions } from 'node:tls';

export interface ProxySettings {
  /** The proxy (http:// or https://), or undefined: direct. */
  url?: URL;
  /** Bypass list, as given. */
  noProxy?: string;
}

const OFF = new Set(['none', 'off', 'direct', 'no']);

/** Reads the proxy file the installers write (missing or broken: nothing). */
export function readProxyFile(dataDir: string): { proxy?: string; noProxy?: string } {
  const p = join(dataDir, 'proxy.json');
  if (!existsSync(p)) return {};
  try {
    // the Windows installer writes UTF-8 with a byte-order mark
    const j = JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
    return {
      proxy: typeof j.proxy === 'string' ? j.proxy : undefined,
      noProxy: typeof j.noProxy === 'string' ? j.noProxy : undefined,
    };
  } catch (e) {
    throw new Error(`${p} is not valid JSON (${(e as Error).message})`);
  }
}

/** The proxy settings from the sources above, in that order. Throws on a proxy URL that cannot work. */
export function resolveProxy(env: NodeJS.ProcessEnv, file: { proxy?: string; noProxy?: string }, dataFile: { proxy?: string; noProxy?: string }): ProxySettings {
  const pick = (...v: (string | undefined)[]) => v.map((x) => x?.trim()).find((x) => !!x);
  const raw = pick(env.GATEWAY_PROXY, file.proxy, dataFile.proxy, env.HTTPS_PROXY, env.https_proxy, env.HTTP_PROXY, env.http_proxy);
  const noProxy = pick(env.GATEWAY_NO_PROXY, file.noProxy, dataFile.noProxy, env.NO_PROXY, env.no_proxy);
  if (!raw || OFF.has(raw.toLowerCase())) return {};
  return { url: parseProxyUrl(raw), noProxy };
}

/** A proxy setting as text for messages: any user:password before the host is hidden. */
export const maskProxyText = (raw: string) => raw.replace(/^([a-z][a-z0-9+.-]*:\/\/)?[^/?#]*@/i, (_m, scheme: string | undefined) => `${scheme ?? ''}***@`);

export function parseProxyUrl(raw: string): URL {
  let u: URL;
  try {
    // "proxy:8080" without a scheme is common in proxy settings: read it as http://
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`);
  } catch {
    throw new Error(
      `The proxy "${maskProxyText(raw)}" is not a valid URL (example: http://user:password@proxy.example.local:8080; write special characters in the password URL-encoded, e.g. @ as %40)`,
    );
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`Proxy protocol ${u.protocol} is not supported: use http:// (or https://)`);
  if (!u.hostname) throw new Error(`The proxy "${maskProxyText(raw)}" has no host`);
  return u;
}

/** The proxy URL without its password, for logs and the status page. */
export function describeProxy(p: ProxySettings): string {
  if (!p.url) return 'none (direct)';
  const shown = `${p.url.protocol}//${p.url.username ? `${decodeURIComponent(p.url.username)}:***@` : ''}${p.url.host}`;
  return p.noProxy ? `${shown} (not for: ${p.noProxy})` : shown;
}

const defaultPort = (protocol: string) => (protocol === 'https:' ? 443 : 80);

function ipv4ToInt(ip: string): number {
  return ip.split('.').reduce((n, part) => (n << 8) + Number(part), 0) >>> 0;
}

/** True when the host bypasses the proxy (NO_PROXY rules as curl reads them, plus IPv4 CIDR). */
export function bypassesProxy(hostname: string, port: number, noProxy: string | undefined): boolean {
  if (!noProxy) return false;
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  for (let entry of noProxy.split(/[\s,]+/).map((e) => e.trim().toLowerCase()).filter(Boolean)) {
    if (entry === '*') return true;
    let entryPort: number | undefined;
    const m = /^(.*):(\d+)$/.exec(entry);
    if (m && !entry.includes('::')) {
      entry = m[1]!;
      entryPort = Number(m[2]);
    }
    if (entryPort !== undefined && entryPort !== port) continue;
    entry = entry.replace(/^\[|\]$/g, '').replace(/\.$/, '');
    const cidr = /^(\d+\.\d+\.\d+\.\d+)\/(\d{1,2})$/.exec(entry);
    if (cidr) {
      if (isIP(host) !== 4) continue;
      const bits = Number(cidr[2]);
      const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
      if ((ipv4ToInt(host) & mask) === (ipv4ToInt(cidr[1]!) & mask)) return true;
      continue;
    }
    const domain = entry.replace(/^\*?\./, '');
    if (host === domain || (!isIP(host) && host.endsWith(`.${domain}`))) return true;
  }
  return false;
}

/** The proxy to use for this URL, or undefined (none set, or the host is on the bypass list). */
export function proxyFor(target: URL, p: ProxySettings): URL | undefined {
  if (!p.url) return undefined;
  const port = Number(target.port || defaultPort(target.protocol));
  return bypassesProxy(target.hostname, port, p.noProxy) ? undefined : p.url;
}

/** Proxy-Authorization header for a proxy URL with user:password, else undefined. */
export function proxyAuthorization(proxy: URL): string | undefined {
  if (!proxy.username) return undefined;
  const cred = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
  return `Basic ${Buffer.from(cred, 'utf8').toString('base64')}`;
}

/** Opens a socket to the proxy itself (TLS when the proxy is https://). */
function connectToProxy(proxy: URL, timeoutMs: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const host = proxy.hostname.replace(/^\[|\]$/g, '');
    const port = Number(proxy.port || defaultPort(proxy.protocol));
    const s: Socket =
      proxy.protocol === 'https:'
        ? tlsConnect({ host, port, servername: isIP(host) ? undefined : host, minVersion: 'TLSv1.2' })
        : netConnect({ host, port });
    const timer = setTimeout(() => s.destroy(new Error(`proxy ${proxy.host} did not answer within ${timeoutMs / 1000} s`)), timeoutMs);
    s.once(proxy.protocol === 'https:' ? 'secureConnect' : 'connect', () => {
      clearTimeout(timer);
      s.removeListener('error', onError);
      resolve(s);
    });
    const onError = (e: Error) => {
      clearTimeout(timer);
      reject(new Error(`proxy ${proxy.host} cannot be reached (${e.message})`));
    };
    s.once('error', onError);
  });
}

/** What a proxy's refusal of a tunnel means, in words an IT department can act on. */
export function proxyRefusal(status: number, target: string, proxy: URL): string {
  if (status === 407) {
    return proxy.username
      ? `proxy ${proxy.host} did not accept the user name and password in the proxy setting (HTTP 407)`
      : `proxy ${proxy.host} requires a login (HTTP 407): put user:password in the proxy setting, or ask IT to let this device through without one`;
  }
  if (status === 403) return `proxy ${proxy.host} does not allow ${target} (HTTP 403): ask IT to allow this address`;
  return `proxy ${proxy.host} refused the connection to ${target} (HTTP ${status})`;
}

/** Opens a CONNECT tunnel through the proxy to host:port and returns the raw socket (before TLS). */
export async function openTunnel(proxy: URL, host: string, port: number, timeoutMs = 15_000): Promise<Socket> {
  // the tunnel is for Tagzon only; never a path to a PLC's S7 port (the read-only tests check who uses this)
  if (port === 102) throw new Error('A proxy tunnel to port 102 (S7) is not allowed');
  const s = await connectToProxy(proxy, timeoutMs);
  const target = `${host.includes(':') ? `[${host}]` : host}:${port}`;
  const auth = proxyAuthorization(proxy);
  s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${auth ? `Proxy-Authorization: ${auth}\r\n` : ''}Proxy-Connection: keep-alive\r\n\r\n`);
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    const timer = setTimeout(() => fail(new Error(`proxy ${proxy.host} did not answer the CONNECT within ${timeoutMs / 1000} s`)), timeoutMs);
    const fail = (e: Error) => {
      cleanup();
      s.destroy();
      reject(e);
    };
    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) {
        if (buf.length > 16 * 1024) fail(new Error(`proxy ${proxy.host} sent an over-long answer to CONNECT`));
        return;
      }
      const statusLine = buf.subarray(0, buf.indexOf('\r\n')).toString('latin1');
      const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(statusLine)?.[1] ?? 0);
      if (status < 200 || status > 299) return fail(new Error(status ? proxyRefusal(status, target, proxy) : `proxy ${proxy.host} sent an unexpected answer: ${statusLine.slice(0, 80)}`));
      cleanup();
      const rest = buf.subarray(end + 4);
      if (rest.length) s.unshift(rest);
      resolve(s);
    };
    const onError = (e: Error) => fail(new Error(`proxy ${proxy.host}: ${e.message}`));
    const onClose = () => fail(new Error(`proxy ${proxy.host} closed the connection during CONNECT`));
    const cleanup = () => {
      clearTimeout(timer);
      s.removeListener('data', onData);
      s.removeListener('error', onError);
      s.removeListener('close', onClose);
    };
    s.on('data', onData);
    s.once('error', onError);
    s.once('close', onClose);
  });
}

/**
 * An https.Agent whose connections run through a CONNECT tunnel. The agent's TLS options (client certificate, CA,
 * minVersion) apply to the TLS session with Tagzon inside the tunnel; keep-alive reuses tunnels.
 */
export class ProxyTunnelAgent extends HttpsAgent {
  constructor(
    private readonly proxy: URL,
    opts: AgentOptions = {},
  ) {
    super(opts);
  }

  // Node's Agent accepts the socket through the callback (asynchronous creation).
  override createConnection(opts: RequestOptions, cb?: (err: Error | null, stream: Duplex) => void): undefined {
    const options = opts as ConnectionOptions & { host?: string; port?: number };
    const host = (options.host ?? 'localhost').replace(/^\[|\]$/g, '');
    const port = Number(options.port ?? 443);
    openTunnel(this.proxy, host, port).then(
      (raw) => {
        const s = tlsConnect({ ...options, socket: raw, servername: options.servername ?? (isIP(host) ? undefined : host) });
        cb?.(null, s);
      },
      (e: Error) => cb?.(e, undefined as unknown as Duplex),
    );
    return undefined;
  }
}
