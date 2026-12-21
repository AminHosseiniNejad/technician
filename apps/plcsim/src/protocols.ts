/**
 * The simulator's other two faces (v0.8), development and CI only:
 *   - S7-1500 Web API: HTTPS JSON-RPC on /api/jsonrpc (Api.Login, Api.Logout, Api.Ping, Api.Browse,
 *     Api.GetPermissions, PlcProgram.Read, Plc.ReadOperatingMode, DiagnosticBuffer.Browse, Alarms.Browse; v0.17 with a
 *     write user, PlcProgram.Write for that user and the keys it may write, like a CPU user with write_value; any other
 *     method answers "method not found" and is recorded in `calls`). Alarm and fault events of the simulation fill
 *     the alarm list and the diagnostic buffer (pushEvent).
 *   - S7comm: ISO-on-TCP with "setup communication" and "read var"; any other S7 function is refused and counted.
 * Both serve the same simulated values as the OPC UA server. Addresses come from the API's node map
 * (apps/api/src/online/nodeMap.ts), so the simulator answers exactly what Tagzon asks for.
 */
import { randomBytes } from 'node:crypto';
import { createServer as httpsServer, type Server as HttpsServer } from 'node:https';
import { createServer as tcpServer, type Server as TcpServer, type Socket } from 'node:net';
import type { ProgramModel } from '@tagzon/program-model';
import { buildNodeMap, webApiName } from '../../api/src/online/nodeMap.js';
import { parseS7Address, type S7Address } from '../../gateway/src/s7/s7ReadOnly.js';

type Value = boolean | number;

/** The part of the simulation's events the Web API face needs (simulation.ts SimEvent). */
export interface WebApiSimEvent {
  kind: 'alarm' | 'diagnostic';
  id: string;
  text: string;
  severity: number;
  active: boolean;
  source: string;
}

export interface ProtocolSimDeps {
  model: ProgramModel;
  value(key: string): Value | undefined;
  /** Checksum keys -> 16 hex digits. */
  bytes(key: string): string | undefined;
  /** v0.17 a Web API write lands in the simulated program's memory. */
  set?(key: string, value: Value): void;
}

// ---------------------------------------------------------------- Web API

export interface WebApiSim {
  url: string;
  port: number;
  /** Every JSON-RPC method called, in order (tests check the gateway only reads). */
  calls: string[];
  /** Feed a simulation event into the alarm list / diagnostic buffer. */
  pushEvent(e: WebApiSimEvent): void;
  stop(): Promise<void>;
}

export async function startWebApiSim(
  deps: ProtocolSimDeps,
  opts: {
    port: number;
    cert: string;
    key: string;
    user: string;
    password: string;
    writePermission?: boolean;
    /** v0.17 a second user with write_value for these keys (and the PLC enable bit's key, served as "Tagzon_Write".Enable). */
    writeUser?: { name: string; password: string; keys: Set<string>; enableKey: string };
  },
): Promise<WebApiSim> {
  const byName = new Map<string, string>();
  for (const m of buildNodeMap(deps.model, 'webapi').values()) byName.set(m.nodeId, m.key);
  if (opts.writeUser) byName.set(webApiName('Tagzon_Write', ['Enable']), opts.writeUser.enableKey);
  const tokens = new Set<string>();
  const writers = new Set<string>(); // tokens of the write user
  const calls: string[] = [];
  const diag: Record<string, unknown>[] = []; // newest first, like the CPU
  const alarms = new Map<string, Record<string, unknown>>();
  let alarmSeq = 0;
  const textIds = new Map<string, number>();
  const pushEvent = (e: WebApiSimEvent) => {
    const time = new Date().toISOString();
    if (e.kind === 'diagnostic') {
      if (!textIds.has(e.id)) textIds.set(e.id, textIds.size + 1);
      diag.unshift({ time, status: e.active ? 'incoming' : 'outgoing', short_text: `${e.text} (${e.source})`, long_text: e.text, event: { textlist_id: 1, text_id: textIds.get(e.id) } });
      diag.length = Math.min(diag.length, 200);
      return;
    }
    const cur = alarms.get(e.id);
    if (e.active && !cur) alarms.set(e.id, { id: String(++alarmSeq), alarm_number: alarmSeq, status: 'incoming', timestamp: time, priority: e.severity, alarm_text: e.text, acknowledgement: { state: 'not_acknowledged' } });
    else if (!e.active && cur) alarms.delete(e.id); // a cleared alarm leaves the CPU's list
  };

  const readVar = (name: string): { result?: unknown; error?: { code: number; message: string } } => {
    const el = /^(.*)\[(\d+)\]$/.exec(name);
    if (el) {
      // element of a byte array served as a range ("DB".arr[0..7])
      const base = [...byName.entries()].find(([n]) => n.startsWith(`${el[1]}[`) && /\[\d+\.\.\d+\]$/.test(n));
      const hex = base ? deps.bytes(base[1]) : undefined;
      if (!base) return { error: { code: 200, message: 'Address does not exist' } };
      const lo = Number(/\[(\d+)\.\.\d+\]$/.exec(base[0])![1]);
      const i = Number(el[2]) - lo;
      const bytes = hex ? Buffer.from(hex, 'hex') : Buffer.alloc(8);
      if (i < 0 || i >= bytes.length) return { error: { code: 200, message: 'Address does not exist' } };
      return { result: bytes[i] };
    }
    const key = byName.get(name);
    const v = key ? deps.value(key) : undefined;
    if (v === undefined) return { error: { code: 200, message: 'Address does not exist' } };
    return { result: v };
  };

  const handle = (req: { id?: number; method?: string; params?: Record<string, unknown> }, token: string | undefined) => {
    const method = String(req.method ?? '');
    calls.push(method);
    const id = req.id;
    switch (method) {
      case 'Api.Login': {
        const w = opts.writeUser;
        const asWriter = !!w && req.params?.user === w.name && req.params?.password === w.password;
        if (!asWriter && (req.params?.user !== opts.user || req.params?.password !== opts.password)) return { jsonrpc: '2.0', id, error: { code: 100, message: 'Login failed' } };
        const t = randomBytes(16).toString('hex');
        tokens.add(t);
        if (asWriter) writers.add(t);
        return { jsonrpc: '2.0', id, result: { token: t } };
      }
      case 'Api.Ping':
        return { jsonrpc: '2.0', id, result: 'plcsim' };
      case 'Api.Browse':
        return {
          jsonrpc: '2.0',
          id,
          result: ['Api.Browse', 'Api.Login', 'Api.Logout', 'Api.Ping', 'Api.GetPermissions', 'PlcProgram.Read', 'PlcProgram.Write', 'Plc.ReadOperatingMode', 'Plc.RequestChangeOperatingMode', 'DiagnosticBuffer.Browse', 'Alarms.Browse', 'Alarms.Acknowledge'].map((name) => ({ name })),
        };
    }
    if (!token || !tokens.has(token)) return { jsonrpc: '2.0', id, error: { code: 2, message: 'Permission denied' } };
    switch (method) {
      case 'Api.Logout':
        tokens.delete(token);
        writers.delete(token);
        return { jsonrpc: '2.0', id, result: true };
      case 'Api.GetPermissions':
        return { jsonrpc: '2.0', id, result: [{ name: 'read_value' }, ...(opts.writePermission || writers.has(token) ? [{ name: 'write_value' }] : [])] };
      case 'PlcProgram.Read':
        return { jsonrpc: '2.0', id, ...readVar(String(req.params?.var ?? '')) };
      case 'PlcProgram.Write': {
        // like a CPU: write_value only for the write user, and only the values it may write
        const name = String(req.params?.var ?? '');
        const key = byName.get(name);
        if (!writers.has(token) || !key || !opts.writeUser?.keys.has(key) || !deps.set) return { jsonrpc: '2.0', id, error: { code: 2, message: 'Permission denied' } };
        const value = req.params?.value;
        const cur = deps.value(key);
        if (typeof value !== typeof cur || (typeof value !== 'number' && typeof value !== 'boolean')) return { jsonrpc: '2.0', id, error: { code: 201, message: 'Invalid value' } };
        deps.set(key, value);
        return { jsonrpc: '2.0', id, result: true };
      }
      case 'Plc.ReadOperatingMode':
        return { jsonrpc: '2.0', id, result: 'run' };
      case 'DiagnosticBuffer.Browse': {
        const count = Math.max(1, Math.min(1000, Number(req.params?.count ?? 50)));
        return { jsonrpc: '2.0', id, result: { entries: diag.slice(0, count), last_modified: new Date().toISOString() } };
      }
      case 'Alarms.Browse': {
        const count = Math.max(1, Math.min(1000, Number(req.params?.count ?? 100)));
        return { jsonrpc: '2.0', id, result: { entries: [...alarms.values()].slice(0, count), last_modified: new Date().toISOString() } };
      }
      default:
        return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } };
    }
  };

  const server: HttpsServer = httpsServer({ cert: opts.cert, key: opts.key }, (req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.method !== 'POST' || req.url !== '/api/jsonrpc') return void res.writeHead(404).end();
      let parsed: unknown;
      try {
        parsed = JSON.parse(body);
      } catch {
        return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
      }
      const token = req.headers['x-auth-token'] as string | undefined;
      const out = Array.isArray(parsed) ? parsed.map((r) => handle(r, token)) : handle(parsed as never, token);
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
    });
  });
  await new Promise<void>((resolve) => server.listen(opts.port, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return {
    url: `https://localhost:${port}`,
    port,
    calls,
    pushEvent,
    stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

// ---------------------------------------------------------------- S7comm

export interface S7Sim {
  url: string;
  port: number;
  /** S7 functions other than setup (0xF0) and read var (0x04) that a client sent (e.g. 0x05 write var). */
  refused: number[];
  stop(): Promise<void>;
}

interface Cell {
  a: S7Address;
  key: string;
}

function encode(a: S7Address, v: Value | string): Buffer {
  const b = Buffer.alloc(a.length);
  if (a.count !== undefined) {
    Buffer.from(String(v), 'hex').copy(b);
    return b;
  }
  const n = typeof v === 'boolean' ? Number(v) : Number(v);
  switch (a.type) {
    case 'Bool': b[0] = v === true ? 1 : 0; break;
    case 'Byte': case 'USInt': case 'Char': b.writeUInt8(n & 0xff); break;
    case 'SInt': b.writeInt8(Math.max(-128, Math.min(127, n))); break;
    case 'Word': case 'UInt': case 'Date': case 'S5Time': b.writeUInt16BE(n & 0xffff); break;
    case 'Int': b.writeInt16BE(Math.max(-32768, Math.min(32767, Math.round(n)))); break;
    case 'DWord': case 'UDInt': case 'Time_Of_Day': b.writeUInt32BE(n >>> 0); break;
    case 'DInt': case 'Time': b.writeInt32BE(Math.round(n) | 0); break;
    case 'Real': b.writeFloatBE(n); break;
    case 'LReal': b.writeDoubleBE(n); break;
    default: break;
  }
  return b;
}

export async function startS7Sim(deps: ProtocolSimDeps, opts: { port: number; pdu?: number }): Promise<S7Sim> {
  const pdu = opts.pdu ?? 240;
  const cells: Cell[] = [];
  const dbs = new Set<number>();
  for (const m of buildNodeMap(deps.model, 's7').values()) {
    const a = parseS7Address(m.nodeId);
    if (!a) continue;
    cells.push({ a, key: m.key });
    if (a.area === 'DB') dbs.add(a.db);
  }
  const refused: number[] = [];

  /** Memory image of one area for [byte, byte+len). */
  const image = (area: S7Address['area'], db: number, byte: number, len: number): Buffer => {
    const out = Buffer.alloc(len);
    for (const c of cells) {
      if (c.a.area !== area || (area === 'DB' && c.a.db !== db)) continue;
      const v = c.a.count !== undefined ? deps.bytes(c.key) : deps.value(c.key);
      if (v === undefined) continue;
      if (c.a.isBit) {
        const at = c.a.byte - byte;
        if (at >= 0 && at < len && v === true) out[at]! |= 1 << (c.a.bit ?? 0);
        continue;
      }
      const data = encode(c.a, v);
      for (let i = 0; i < data.length; i++) {
        const at = c.a.byte + i - byte;
        if (at >= 0 && at < len) out[at] = data[i]!;
      }
    }
    return out;
  };

  const AREAS: Record<number, S7Address['area']> = { 0x81: 'I', 0x82: 'Q', 0x83: 'M', 0x84: 'DB' };
  const tpkt = (p: Buffer) => Buffer.concat([Buffer.from([3, 0, (p.length + 4) >> 8, (p.length + 4) & 0xff]), p]);
  const ack = (ref: Buffer, params: Buffer, data: Buffer, errClass = 0, errCode = 0) =>
    tpkt(
      Buffer.concat([
        Buffer.from([0x02, 0xf0, 0x80, 0x32, 0x03, 0, 0, ref[0]!, ref[1]!, params.length >> 8, params.length & 0xff, data.length >> 8, data.length & 0xff, errClass, errCode]),
        params,
        data,
      ]),
    );

  const onFrame = (sock: Socket, f: Buffer) => {
    if (f[5] === 0xe0) {
      // COTP CR -> CC (accept any rack/slot whose TSAP is 01.xx)
      sock.write(tpkt(Buffer.from([0x11, 0xd0, 0x00, 0x01, 0x00, 0x01, 0x00, 0xc0, 0x01, 0x0a, 0xc1, 0x02, 0x01, 0x00, 0xc2, 0x02, f[20] ?? 1, f[21] ?? 1])));
      return;
    }
    const s7 = 7;
    if (f[s7] !== 0x32 || f[s7 + 1] !== 0x01) return;
    const ref = f.subarray(s7 + 4, s7 + 6);
    const fn = f[s7 + 10]!;
    if (fn === 0xf0) {
      sock.write(ack(ref, Buffer.from([0xf0, 0x00, 0x00, 0x01, 0x00, 0x01, pdu >> 8, pdu & 0xff]), Buffer.alloc(0)));
      return;
    }
    if (fn !== 0x04) {
      refused.push(fn);
      sock.write(ack(ref, Buffer.from([fn, 0]), Buffer.alloc(0), 0x85, 0x00));
      return;
    }
    const n = f[s7 + 11]!;
    const parts: Buffer[] = [];
    for (let i = 0; i < n; i++) {
      const o = s7 + 12 + 12 * i;
      const ts = f[o + 3]!;
      const len = f.readUInt16BE(o + 4);
      const db = f.readUInt16BE(o + 6);
      const area = AREAS[f[o + 8]!];
      const bitAddr = (f[o + 9]! << 16) | (f[o + 10]! << 8) | f[o + 11]!;
      const byte = bitAddr >> 3;
      let item: Buffer;
      if (!area || (area === 'DB' && !dbs.has(db))) item = Buffer.from([0x0a, 0x00, 0x00, 0x00]);
      else if (byte + len > 8192) item = Buffer.from([0x05, 0x00, 0x00, 0x00]);
      else if (ts === 0x01) {
        const bit = (image(area, db, byte, 1)[0]! >> (bitAddr & 7)) & 1;
        item = Buffer.from([0xff, 0x03, 0x00, 0x01, bit]);
      } else {
        const data = image(area, db, byte, len);
        item = Buffer.concat([Buffer.from([0xff, 0x04, (len * 8) >> 8, (len * 8) & 0xff]), data]);
      }
      if (i < n - 1 && item.length % 2) item = Buffer.concat([item, Buffer.from([0])]);
      parts.push(item);
    }
    sock.write(ack(ref, Buffer.from([0x04, n]), Buffer.concat(parts)));
  };

  const server: TcpServer = tcpServer((sock) => {
    let buf = Buffer.alloc(0);
    sock.on('data', (c) => {
      buf = Buffer.concat([buf, c]);
      while (buf.length >= 4 && buf.length >= buf.readUInt16BE(2)) {
        const len = buf.readUInt16BE(2);
        onFrame(sock, buf.subarray(0, len));
        buf = buf.subarray(len);
      }
    });
    sock.on('error', () => undefined);
  });
  const open = new Set<Socket>();
  server.on('connection', (s) => {
    open.add(s);
    s.on('close', () => open.delete(s));
  });
  await new Promise<void>((resolve) => server.listen(opts.port, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return {
    url: `s7://127.0.0.1:${port}?rack=0&slot=1`,
    port,
    refused,
    stop: () =>
      new Promise<void>((resolve) => {
        for (const s of open) s.destroy();
        server.close(() => resolve());
      }),
  };
}
