/**
 * THE ONLY MODULE OF THE GATEWAY THAT TALKS TO THE S7-1500 WEB API (JSON-RPC 2.0 over HTTPS, POST /api/jsonrpc).
 *
 * Read-only by construction: every request goes through rpc(), which refuses any method outside READ_METHODS
 * (login/logout, ping, method list, the user's permissions, PlcProgram.Read, and since v0.9 the operating mode, the
 * diagnostic buffer and the alarm list). PlcProgram.Write, Plc.RequestChangeOperatingMode, Alarms.Acknowledge,
 * file/ticket/backup methods and everything else cannot be sent. test/readonly.test.ts checks the list and the source.
 * Method availability differs by firmware: Api.Browse is called on connect and only methods the CPU lists are used.
 *
 * TLS pinning: the CPU's certificate (usually self-signed or from the TIA project CA) is not checked against a CA.
 * Instead probeCertificate() fetches it without sending anything, an admin approves its SHA-1 thumbprint in
 * Tagzon, and every later connection is handed to HTTP only after the server presented exactly that certificate.
 * The password is therefore only ever sent to the approved CPU.
 */
import { createHash } from 'node:crypto';
import { Agent, request, type RequestOptions } from 'node:https';
import { isIP } from 'node:net';
import { connect as tlsConnect, type ConnectionOptions, type TLSSocket } from 'node:tls';
import type { Duplex } from 'node:stream';

/** The only JSON-RPC methods this module can call. */
export const READ_METHODS = Object.freeze([
  'Api.Login',
  'Api.Logout',
  'Api.Ping',
  'Api.Browse',
  'Api.GetPermissions',
  'PlcProgram.Read',
  'Plc.ReadOperatingMode',
  'DiagnosticBuffer.Browse',
  'Alarms.Browse',
] as const);
type ReadMethod = (typeof READ_METHODS)[number];

export interface WebApiReadResult {
  quality: string;
  value: unknown;
}

const sha1 = (der: Buffer) => createHash('sha1').update(der).digest('hex');

export function webApiTarget(url: string): { host: string; port: number } {
  const u = new URL(url);
  if (u.protocol !== 'https:') throw new Error('The Web API endpoint must be https://');
  return { host: u.hostname.replace(/^\[|\]$/g, ''), port: Number(u.port || 443) };
}

function tlsOptions(host: string, port: number): ConnectionOptions {
  // The CPU certificate is verified by pinning below, not by a CA chain or host name.
  const o: ConnectionOptions = { host, port, rejectUnauthorized: false, minVersion: 'TLSv1.2' };
  if (!isIP(host)) o.servername = host;
  return o;
}

/** TLS handshake only (no HTTP request, no credentials): the server certificate as DER. */
export function probeCertificate(url: string, timeoutMs = 5000): Promise<Buffer> {
  const { host, port } = webApiTarget(url);
  return new Promise((resolve, reject) => {
    const sock = tlsConnect(tlsOptions(host, port));
    const t = setTimeout(() => {
      sock.destroy();
      reject(new Error(`No answer from ${host}:${port}`));
    }, timeoutMs);
    sock.once('secureConnect', () => {
      clearTimeout(t);
      const der = sock.getPeerCertificate()?.raw;
      sock.destroy();
      if (der?.length) resolve(der);
      else reject(new Error('Server sent no certificate'));
    });
    sock.once('error', (e) => {
      clearTimeout(t);
      reject(e);
    });
  });
}

/** HTTPS agent that hands a socket to HTTP only after the server showed the pinned certificate. */
export class PinnedAgent extends Agent {
  constructor(private readonly thumbprint: string) {
    super({ keepAlive: true, maxSockets: 1 });
  }
  override createConnection(options: RequestOptions, cb?: (err: Error | null, s: Duplex) => void): Duplex | undefined {
    const host = String(options.host ?? 'localhost');
    const sock: TLSSocket = tlsConnect({ ...tlsOptions(host, Number(options.port ?? 443)) });
    let done = false;
    const finish = (err: Error | null) => {
      if (done) return;
      done = true;
      if (err) {
        sock.destroy();
        cb?.(err, sock);
      } else cb?.(null, sock);
    };
    sock.once('secureConnect', () => {
      const der = sock.getPeerCertificate()?.raw;
      if (!der?.length || sha1(der) !== this.thumbprint) finish(new Error('Server certificate does not match the approved thumbprint'));
      else finish(null);
    });
    sock.once('error', (e) => finish(e));
    return undefined;
  }
}

interface RpcResponse {
  id: number;
  result?: unknown;
  error?: { code: number; message?: string };
}

/** One diagnostic buffer entry as the CPU reports it (fields differ slightly by firmware; all optional). */
export interface WebApiDiagEntry {
  time?: string;
  status?: string;
  short_text?: string;
  long_text?: string;
  event?: { textlist_id?: number; text_id?: number };
}

/** One entry of the CPU's alarm list. */
export interface WebApiAlarm {
  id?: string;
  alarm_number?: number;
  status?: string;
  timestamp?: string;
  priority?: number;
  alarm_text?: string;
  info_text?: string;
  acknowledgement?: { state?: string; timestamp?: string };
}

export interface WebApiSession {
  /** Permission names of the logged-in user (e.g. read_value, write_value). */
  permissions(): Promise<string[]>;
  /** Method names this CPU offers (Api.Browse); empty when the CPU does not list them. */
  methods(): Promise<string[]>;
  /** "run", "stop", "startup", ... (Plc.ReadOperatingMode). */
  operatingMode(): Promise<string | undefined>;
  /** Newest diagnostic buffer entries first (DiagnosticBuffer.Browse). */
  diagnosticBuffer(count: number, language?: string): Promise<WebApiDiagEntry[]>;
  /** The CPU's current alarm list (Alarms.Browse; reading does not acknowledge). */
  alarms(count: number, language?: string): Promise<WebApiAlarm[]>;
  /** Read variables by Web API name; `"DB".arr[0..7]` reads 8 elements and returns them as one hex string. */
  read(names: string[]): Promise<WebApiReadResult[]>;
  close(): Promise<void>;
}

const RANGE = /^(.*)\[(-?\d+)\.\.(-?\d+)\]$/;
const BATCH = 50;

/** Web API error -> quality. Codes from the S7-1500 Web API manual; texts as a fallback across firmware versions. */
export function qualityOfError(e: { code: number; message?: string }): string {
  const msg = e.message ?? '';
  if (e.code === 2 || /permission/i.test(msg)) return 'Bad_UserAccessDenied';
  if ((e.code >= 200 && e.code <= 205) || /address|exist|unsupported|invalid.*(name|var)/i.test(msg)) return 'Bad_NodeIdUnknown';
  if (e.code === 4 || /busy/i.test(msg)) return 'Bad_ResourceUnavailable';
  return 'Bad_UnexpectedError';
}

/**
 * Log in to the Web API of an approved CPU. `thumbprint` must be the admin-approved SHA-1 of the server certificate;
 * the connection is refused before the password is sent if the server shows any other certificate.
 */
export async function openWebApiSession(opts: { url: string; thumbprint: string; username: string; password: string; timeoutMs?: number }): Promise<WebApiSession> {
  const { host, port } = webApiTarget(opts.url);
  const agent = new PinnedAgent(opts.thumbprint);
  const timeoutMs = opts.timeoutMs ?? 10_000;
  let token: string | undefined;
  let nextId = 1;

  const rpc = (calls: { method: ReadMethod; params?: Record<string, unknown> }[]): Promise<RpcResponse[]> => {
    for (const c of calls) if (!(READ_METHODS as readonly string[]).includes(c.method)) throw new Error(`Refused: ${c.method} is not a read method`);
    const ids = calls.map(() => nextId++);
    const body = JSON.stringify(calls.map((c, i) => ({ jsonrpc: '2.0', id: ids[i], method: c.method, ...(c.params ? { params: c.params } : {}) })));
    return new Promise((resolve, reject) => {
      const headers: Record<string, string> = { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) };
      if (token) headers['X-Auth-Token'] = token;
      const req = request({ host, port, path: '/api/jsonrpc', method: 'POST', agent, headers, timeout: timeoutMs }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          if ((res.statusCode ?? 0) >= 400) return reject(new Error(`Web API answered HTTP ${res.statusCode}`));
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as RpcResponse | RpcResponse[];
            const byId = new Map((Array.isArray(parsed) ? parsed : [parsed]).map((r) => [r?.id, r]));
            // answers in call order; a missing answer becomes an error entry
            resolve(ids.map((id) => byId.get(id) ?? { id, error: { code: -1, message: 'no answer' } }));
          } catch {
            reject(new Error('Web API sent an invalid JSON-RPC answer'));
          }
        });
        res.on('error', reject);
      });
      req.on('timeout', () => req.destroy(new Error('Web API request timed out')));
      req.on('error', reject);
      req.end(body);
    });
  };

  const login = async () => {
    token = undefined;
    const [r] = await rpc([{ method: 'Api.Login', params: { user: opts.username, password: opts.password } }]);
    const t = r?.result && typeof r.result === 'object' ? (r.result as { token?: string }).token : undefined;
    if (!t) throw new Error(`Web API login failed${r?.error ? `: ${r.error.message ?? r.error.code}` : ''}`);
    token = t;
  };
  await login();

  const readOnce = async (vars: string[]): Promise<WebApiReadResult[]> => {
    const out: WebApiReadResult[] = [];
    for (let i = 0; i < vars.length; i += BATCH) {
      const chunk = vars.slice(i, i + BATCH);
      const res = await rpc(chunk.map((v) => ({ method: 'PlcProgram.Read' as const, params: { var: v, mode: 'simple' } })));
      for (const r of res) {
        if (r.error) out.push({ quality: r.error.code === -1 ? 'Bad_NoCommunication' : qualityOfError(r.error), value: null });
        else out.push({ quality: 'Good', value: r.result });
      }
    }
    return out;
  };

  /** One call that re-logs in once when the token expired (the CPU drops idle sessions after about 120 s). */
  const call = async (method: ReadMethod, params?: Record<string, unknown>): Promise<RpcResponse> => {
    let [r] = await rpc([{ method, params }]);
    if (r?.error && r.error.code === 2) {
      await login();
      [r] = await rpc([{ method, params }]);
    }
    return r ?? { id: -1, error: { code: -1, message: 'no answer' } };
  };
  const entriesOf = <T>(r: RpcResponse): T[] => {
    if (r.error) throw new Error(`Web API: ${r.error.message ?? r.error.code}`);
    const res = r.result as { entries?: unknown } | unknown[] | undefined;
    const list = Array.isArray(res) ? res : Array.isArray((res as { entries?: unknown })?.entries) ? (res as { entries: unknown[] }).entries : [];
    return list.filter((e): e is T => !!e && typeof e === 'object');
  };

  const session: WebApiSession = {
    async methods() {
      const r = await call('Api.Browse');
      return Array.isArray(r.result) ? (r.result as { name?: string }[]).map((m) => String(m?.name ?? '')).filter(Boolean) : [];
    },
    async operatingMode() {
      const r = await call('Plc.ReadOperatingMode');
      return typeof r.result === 'string' ? r.result : undefined;
    },
    async diagnosticBuffer(count, language = 'en-US') {
      return entriesOf<WebApiDiagEntry>(await call('DiagnosticBuffer.Browse', { language, count }));
    },
    async alarms(count, language = 'en-US') {
      return entriesOf<WebApiAlarm>(await call('Alarms.Browse', { language, count }));
    },
    async permissions() {
      const [r] = await rpc([{ method: 'Api.GetPermissions' }]);
      return Array.isArray(r?.result) ? (r.result as { name?: string }[]).map((p) => String(p?.name ?? '')).filter(Boolean) : [];
    },
    async read(names) {
      // expand "x[0..7]" ranges into element reads
      const plan = names.map((n) => {
        const m = RANGE.exec(n);
        if (!m) return { vars: [n], range: false };
        const lo = Number(m[2]);
        const hi = Number(m[3]);
        return { vars: Array.from({ length: Math.max(0, hi - lo + 1) }, (_, k) => `${m[1]}[${lo + k}]`), range: true };
      });
      const flat = plan.flatMap((p) => p.vars);
      let res = await readOnce(flat);
      // an expired token shows as "permission denied" on everything: log in again once
      if (res.length && res.every((r) => r.quality === 'Bad_UserAccessDenied')) {
        await login();
        res = await readOnce(flat);
      }
      let k = 0;
      return plan.map((p) => {
        const part = res.slice(k, (k += p.vars.length));
        if (!p.range) return part[0]!;
        const bad = part.find((r) => r.quality !== 'Good');
        if (bad) return bad;
        if (!part.every((r) => typeof r.value === 'number' && r.value >= 0 && r.value <= 255)) return { quality: 'Bad_TypeMismatch', value: null };
        return { quality: 'Good', value: Buffer.from(part.map((r) => r.value as number)).toString('hex') };
      });
    },
    async close() {
      try {
        if (token) await rpc([{ method: 'Api.Logout' }]);
      } catch {
        // the CPU drops the token after its idle timeout anyway
      }
      token = undefined;
      agent.destroy();
    },
  };
  return Object.freeze(session);
}
