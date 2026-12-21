/**
 * THE ONLY MODULE OF THE GATEWAY THAT WRITES OVER THE S7-1500 WEB API (v0.17). webApiReadOnly.ts stays read-only;
 * test/readonly.test.ts keeps it that way and allows PlcProgram.Write here only, on one line.
 *
 * The same plant-side checks as the OPC UA writer (opcua/writer.ts), refused at the first failure:
 *   - writing is switched on locally on this gateway PC (GATEWAY_WRITE_ENABLED=yes) with a Web API user for writing
 *     (GATEWAY_WRITE_WEBAPI_USER / _PASSWORD, or GATEWAY_WRITE_USER / _PASSWORD), not the read user;
 *   - the local stop switch is off; the key is on the gateway's own allow-list when one is set;
 *   - the write has not expired; type, minimum, maximum;
 *   - HTTPS to exactly the approved CPU certificate (pinned before the password is sent);
 *   - the PLC enable bit reads true just before writing (the PLC program has the last word);
 *   - the step from the value read just before stays within the largest single change.
 * Then one value is written (PlcProgram.Write), read back and reported; the session is logged out after each write.
 */
import { request } from 'node:https';
import type { GatewayWrite, WriteResult, WriteValue } from '@tagzon/api-contract';
import { localRefusal, type WriterConfig } from '../opcua/writer.js';
import { PinnedAgent, qualityOfError, webApiTarget } from './webApiReadOnly.js';

/** The only JSON-RPC methods this module can call. */
export const WRITER_METHODS = Object.freeze(['Api.Login', 'Api.Logout', 'PlcProgram.Read', 'PlcProgram.Write'] as const);
type WriterMethod = (typeof WRITER_METHODS)[number];

export interface WebApiWriteTarget {
  url: string;
  approvedThumbprint?: string;
  timeoutMs?: number;
}

interface Rpc {
  id: number;
  result?: unknown;
  error?: { code: number; message?: string };
}

/** The Web API user for writing: its own, else the general write user. */
export function webApiWriterConfig(cfg: WriterConfig): WriterConfig {
  return { ...cfg, username: cfg.webapiUsername ?? cfg.username, password: cfg.webapiPassword ?? cfg.password };
}

const same = (a: unknown, b: unknown) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) <= Math.max(1e-6, Math.abs(b) * 1e-6) : a === b);
const plainValue = (v: unknown): WriteValue | null => (typeof v === 'number' || typeof v === 'boolean' ? v : null);
const errText = (e: { code: number; message?: string }) => `${e.message ?? 'error'} (${e.code}, ${qualityOfError(e)})`;

/** Execute one approved write over the Web API. Never throws: every outcome is a WriteResult. */
export async function executeWebApiWrite(cfg: WriterConfig, target: WebApiWriteTarget, w: GatewayWrite, stopped: boolean): Promise<WriteResult> {
  const at = () => new Date().toISOString();
  const wc = webApiWriterConfig(cfg);
  const refused = localRefusal(wc, w, Date.now(), stopped);
  if (refused) return { id: w.id, ok: false, error: refused, at: at() };
  if (!target.approvedThumbprint) return { id: w.id, ok: false, error: 'The PLC certificate is not approved', at: at() };
  // a Web API name of one variable; "x[0..7]" byte ranges are read-only
  if (!w.nodeId || /\[\s*-?\d+\s*\.\.\s*-?\d+\s*\]$/.test(w.nodeId) || !w.enableNodeId) return { id: w.id, ok: false, error: 'This value has no single Web API variable to write', at: at() };

  let host: string;
  let port: number;
  try {
    ({ host, port } = webApiTarget(target.url));
  } catch (err) {
    return { id: w.id, ok: false, error: (err as Error).message, at: at() };
  }
  const agent = new PinnedAgent(target.approvedThumbprint);
  const timeoutMs = target.timeoutMs ?? 10_000;
  let token: string | undefined;
  let nextId = 1;
  const rpc = (calls: { method: WriterMethod; params?: Record<string, unknown> }[]): Promise<Rpc[]> => {
    for (const c of calls) if (!(WRITER_METHODS as readonly string[]).includes(c.method)) throw new Error(`Refused: ${c.method}`);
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
            const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Rpc | Rpc[];
            const byId = new Map((Array.isArray(parsed) ? parsed : [parsed]).map((r) => [r?.id, r]));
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

  let before: WriteValue | null = null;
  try {
    const [login] = await rpc([{ method: 'Api.Login', params: { user: wc.username, password: wc.password } }]);
    token = login?.result && typeof login.result === 'object' ? (login.result as { token?: string }).token : undefined;
    if (!token) return { id: w.id, ok: false, error: `Web API login failed${login?.error ? `: ${errText(login.error)}` : ''}`, at: at() };

    const [en, cur] = await rpc([
      { method: 'PlcProgram.Read', params: { var: w.enableNodeId, mode: 'simple' } },
      { method: 'PlcProgram.Read', params: { var: w.nodeId, mode: 'simple' } },
    ]);
    if (en?.error || en?.result !== true) return { id: w.id, ok: false, error: en?.error ? `The PLC enable bit cannot be read: ${errText(en.error)}` : 'The PLC enable bit is not on', at: at() };
    if (!cur || cur.error) return { id: w.id, ok: false, error: `The value cannot be read${cur?.error ? `: ${errText(cur.error)}` : ''}`, at: at() };
    before = plainValue(cur.result);
    if (w.maxStep !== undefined && (typeof before !== 'number' || typeof w.value !== 'number' || Math.abs(w.value - before) > w.maxStep))
      return { id: w.id, ok: false, before, error: `The change from ${String(before)} is larger than ${w.maxStep}`, at: at() };

    // the one write
    const [wr] = await rpc([{ method: 'PlcProgram.Write', params: { var: w.nodeId, value: w.value, mode: 'simple' } }]);
    if (!wr || wr.error || wr.result !== true) return { id: w.id, ok: false, before, error: `The PLC refused the write${wr?.error ? `: ${errText(wr.error)}` : ''}`, at: at() };

    const [back] = await rpc([{ method: 'PlcProgram.Read', params: { var: w.nodeId, mode: 'simple' } }]);
    const after = back && !back.error ? plainValue(back.result) : null;
    if (!same(after, w.value)) return { id: w.id, ok: false, before, after, error: `Read back ${String(after)} instead of ${String(w.value)} (the PLC program may have changed it)`, at: at() };
    return { id: w.id, ok: true, before, after, at: at() };
  } catch (err) {
    return { id: w.id, ok: false, before, error: `Write failed: ${(err as Error).message}`, at: at() };
  } finally {
    if (token) await rpc([{ method: 'Api.Logout' }]).catch(() => undefined);
    agent.destroy();
  }
}
