/**
 * Read-only enforcement: the gateway reads through a wrapper that cannot change a PLC value.
 * 1. Source scan of every .ts file in apps/gateway/src.
 * 2. The runtime wrapper objects expose no write / call / method / history functions.
 * 3. v0.12: approved writes go through opcua/writer.ts only: one write line, imported only by gateway.ts.
 * 4. v0.17: over the Web API, through webapi/webApiWriter.ts only: one PlcProgram.Write line, imported only by gateway.ts.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { startPlcSim } from '../../plcsim/src/server.js';
import { connectReadOnly } from '../src/opcua/readOnlySession.js';
import { TEST_PKI, freePort } from './helpers.js';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '../src');
const WRAPPER = join('opcua', 'readOnlySession.ts');

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? tsFiles(p) : p.endsWith('.ts') ? [p] : [];
  });
}

const FORBIDDEN_CALLS = [/\.write\s*\(/, /writeSingleNode/, /\.call\s*\(/, /callMethod/, /historyUpdate/i];
/**
 * v0.8: the S7comm module must put bytes on its TCP socket. That single transport line is allowed; what it can send is
 * checked below (only the frame builders for connect, setup 0xF0 and read var 0x04 exist).
 */
const S7_MODULE = join('s7', 's7ReadOnly.ts');
const WRITER = join('opcua', 'writer.ts');
/** v0.22: the HTTP proxy tunnel to Tagzon opens a TCP socket to the proxy and writes one CONNECT request on it. */
const PROXY_MODULE = 'proxy.ts';
const ALLOWED_LINES = new Map([
  [PROXY_MODULE, /^s\.write\(`CONNECT \$\{target\} HTTP\/1\.1\\r\\nHost: \$\{target\}/],
  [S7_MODULE, /^sock\.write\(frame\); \/\/ only frames built above/],
  [WRITER, /^const status = await session\.write\(\{ nodeId: w\.nodeId, attributeId: AttributeIds\.Value, value: \{ value: new Variant\(/],
]);
const WEBAPI_MODULE = join('webapi', 'webApiReadOnly.ts');
const WEBAPI_WRITER = join('webapi', 'webApiWriter.ts');
const FORBIDDEN_KEY = /write|call|method|history/i;

describe('gateway read-only enforcement', () => {
  const files = tsFiles(SRC);

  it('finds the sources', () => {
    expect(files.length).toBeGreaterThan(3);
    expect(files.some((f) => f.endsWith(WRAPPER))).toBe(true);
  });

  it('no source file uses write / call / method invocation / history update', () => {
    const hits: string[] = [];
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      const allowed = ALLOWED_LINES.get(relative(SRC, f));
      text.split('\n').forEach((line, i) => {
        if (allowed?.test(line.trim())) return;
        for (const re of FORBIDDEN_CALLS) if (re.test(line)) hits.push(`${relative(SRC, f)}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(hits).toEqual([]);
  });

  it('the S7comm module only knows the setup (0xF0) and read var (0x04) functions', () => {
    const text = readFileSync(join(SRC, S7_MODULE), 'utf8');
    // S7 job header 0x32 0x01 ... then the function code: only these builders exist
    const builders = [...text.matchAll(/^export function (\w+)\(/gm)].map((m) => m[1]).sort();
    expect(builders).toEqual(['connectionRequest', 'decodeValue', 'parseReadVarResponse', 'parseS7Address', 'planReads', 'readVarRequest', 'setupCommunication']);
    expect(text).toMatch(/params\[0\] = 0x04;/);
    expect(text).toMatch(/\[0xf0, 0x00, 0x00, 0x01/);
    expect(text).not.toMatch(/0x05\s*[,;]\s*\/\/\s*write|write ?var\s*\(|0x1[ad]\b|0x28\b|0x29\b/i); // no write var, up/download, PLC control/stop
    // only the S7 module opens TCP sockets
    for (const f of files) {
      if (relative(SRC, f) === S7_MODULE || relative(SRC, f) === PROXY_MODULE) continue;
      expect(readFileSync(f, 'utf8'), relative(SRC, f)).not.toMatch(/import\s*\{[^}]*\bconnect\b[^}]*\}\s*from\s*['"]node:net['"]|createConnection\(\{ *port: *102/);
    }
  });

  it('v0.22: the proxy tunnel serves the uplink to Tagzon only, never a PLC link', () => {
    const proxy = readFileSync(join(SRC, PROXY_MODULE), 'utf8');
    expect(proxy.split('\n').filter((l) => /\.write\s*\(/.test(l))).toHaveLength(1);
    expect(proxy).toMatch(/if \(port === 102\) throw/);
    for (const f of files) {
      const rel = relative(SRC, f);
      const text = readFileSync(f, 'utf8');
      // the socket-opening parts are used by the uplink only
      if (rel !== PROXY_MODULE && rel !== 'uplink.ts') expect(text, rel).not.toMatch(/\b(openTunnel|ProxyTunnelAgent)\b/);
      // and no PLC link (OPC UA, Web API, S7comm, the link wrappers) reaches the uplink or the proxy
      if (/^(opcua|webapi|s7)[\\/]|^(plc|link|pollLink)\.ts$/.test(rel)) expect(text, rel).not.toMatch(/from ['"][./]*(uplink|proxy)\.js['"]/);
    }
  });

  it('the Web API module names no JSON-RPC method outside its read list', () => {
    const text = readFileSync(join(SRC, WEBAPI_MODULE), 'utf8');
    const methods = new Set([...text.matchAll(/'((?:Api|PlcProgram|Plc|Files|WebApp|Alarms|DiagnosticBuffer|Project|Syslog|Modules|Redundancy|Tickets)\.\w+)'/g)].map((m) => m[1]));
    expect([...methods].sort()).toEqual([
      'Alarms.Browse',
      'Api.Browse',
      'Api.GetPermissions',
      'Api.Login',
      'Api.Logout',
      'Api.Ping',
      'DiagnosticBuffer.Browse',
      'Plc.ReadOperatingMode',
      'PlcProgram.Read',
    ]);
    // nothing that writes, acknowledges, changes mode or touches files
    const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(code).not.toMatch(/Write|Acknowledge|RequestChange|Files\.|Tickets\.|Backup|Restore/);
    for (const f of files) {
      if (relative(SRC, f) === WEBAPI_MODULE || relative(SRC, f) === WEBAPI_WRITER) continue;
      expect(readFileSync(f, 'utf8'), relative(SRC, f)).not.toMatch(/\/api\/jsonrpc|PlcProgram\./);
    }
  });

  it('writer.ts is the only writer: one write line, no method calls, only gateway.ts imports it', () => {
    const text = readFileSync(join(SRC, WRITER), 'utf8');
    expect(text.split('\n').filter((l) => /\.write\s*\(/.test(l))).toHaveLength(1);
    expect(text).not.toMatch(/\.call\s*\(|callMethod|historyUpdate|writeSingleNode/i);
    expect([...text.matchAll(/^export (?:async )?function (\w+)/gm)].map((m) => m[1]).sort()).toEqual(['executeWrite', 'localRefusal']);
    // runtime imports only (config.ts may import the WriterConfig type)
    const runtimeImport = /^import\s+(?!type\b)[^;]*?from\s+['"]\.{1,2}\/(?:opcua\/)?writer\.js['"]/m;
    const importers = files.filter((f) => runtimeImport.test(readFileSync(f, 'utf8'))).map((f) => relative(SRC, f).split(sep).join('/'));
    // the Web API writer reuses its plant-side checks (localRefusal)
    expect(importers).toEqual(['gateway.ts', 'webapi/webApiWriter.ts']);
    const webWriter = readFileSync(join(SRC, WEBAPI_WRITER), 'utf8');
    expect(webWriter).toMatch(/^import \{ localRefusal, type WriterConfig \} from '\.\.\/opcua\/writer\.js';$/m);
  });

  it('webApiWriter.ts is the only Web API writer: four methods, one PlcProgram.Write line, only gateway.ts imports it', () => {
    const text = readFileSync(join(SRC, WEBAPI_WRITER), 'utf8');
    const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const methods = new Set([...code.matchAll(/'((?:Api|PlcProgram|Plc|Files|WebApp|Alarms|DiagnosticBuffer|Project|Syslog|Modules|Redundancy|Tickets)\.\w+)'/g)].map((m) => m[1]));
    expect([...methods].sort()).toEqual(['Api.Login', 'Api.Logout', 'PlcProgram.Read', 'PlcProgram.Write']);
    // the method list itself, plus exactly one call
    expect(code.split('\n').filter((l) => /method: 'PlcProgram\.Write'/.test(l))).toHaveLength(1);
    expect(code).not.toMatch(/Acknowledge|RequestChange|Files\.|Tickets\.|Backup|Restore|\.write\s*\(/);
    expect([...text.matchAll(/^export (?:async )?function (\w+)/gm)].map((m) => m[1]).sort()).toEqual(['executeWebApiWrite', 'webApiWriterConfig']);
    const runtimeImport = /^import\s+(?!type\b)[^;]*?from\s+['"]\.{1,2}\/(?:webapi\/)?webApiWriter\.js['"]/m;
    const importers = files.filter((f) => runtimeImport.test(readFileSync(f, 'utf8'))).map((f) => relative(SRC, f).split(sep).join('/'));
    expect(importers).toEqual(['gateway.ts']);
  });

  it('only readOnlySession.ts (and writer.ts) import node-opcua, and nothing named write/call', () => {
    const hits: string[] = [];
    const importRe = /import\s+(?:type\s+)?([\s\S]*?)\s+from\s+['"](node-opcua[^'"]*)['"]/g;
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      const rel = relative(SRC, f);
      for (const m of text.matchAll(importRe)) {
        const names = m[1];
        if (/write|call/i.test(names) || /write|call/i.test(m[2])) hits.push(`${rel}: imports ${names.replace(/\s+/g, ' ')} from ${m[2]}`);
        if (rel !== WRAPPER && rel !== WRITER) hits.push(`${rel}: imports ${m[2]} outside the wrapper`);
      }
      if (/require\(\s*['"]node-opcua|import\(\s*['"]node-opcua/.test(text)) hits.push(`${rel}: dynamic node-opcua import`);
    }
    expect(hits).toEqual([]);
  });

  it('the wrapper objects have no write/call/method/history keys at runtime', async () => {
    const sim = await startPlcSim({ port: await freePort(), pkiDir: join(TEST_PKI, 'server'), password: 'pw-test' });
    const allKeys = (o: object) => {
      const keys = new Set<string>();
      for (let p: object | null = o; p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
        for (const k of Reflect.ownKeys(p)) keys.add(String(k));
      }
      return [...keys];
    };
    const conn = await connectReadOnly({ endpointUrl: sim.endpointUrl, pkiDir: join(TEST_PKI, 'gateway') });
    try {
      const session = await conn.openSession('tagzon-ro', 'pw-test');
      const sub = await session.createSubscription(200);
      for (const o of [conn, session, sub]) {
        expect(Object.isFrozen(o)).toBe(true);
        expect(allKeys(o).filter((k) => FORBIDDEN_KEY.test(k))).toEqual([]);
      }
      expect(allKeys(session).sort()).toEqual(['browse', 'close', 'createSubscription', 'read', 'sessionTimeoutMs']);
      expect(allKeys(sub).sort()).toEqual(['granted', 'monitor', 'monitorEvents', 'terminate', 'unmonitor']);
      // the two non-function keys are plain values for the connection log
      expect(typeof session.sessionTimeoutMs).toBe('number');
      expect(Object.values(sub.granted).every((v) => typeof v === 'number')).toBe(true);
      // read works through the wrapper
      const [v] = await session.read([{ nodeId: 'ns=3;s="Motor_Run"', attribute: 'Value' }]);
      expect(v.quality).toBe('Good');
      const refs = await session.browse('ns=3;s=Inputs');
      expect(refs.map((r) => r.browseName)).toContain('Start_PB');
      await sub.terminate();
    } finally {
      await conn.close();
      await sim.stop();
    }
  });
});
