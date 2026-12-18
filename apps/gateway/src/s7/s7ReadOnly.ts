/**
 * THE ONLY MODULE OF THE GATEWAY THAT SPEAKS S7comm (ISO-on-TCP, RFC 1006, port 102).
 *
 * Read-only by construction: the only S7 frames this module can build are
 *   COTP connection request, "setup communication" (function 0xF0) and "read var" (function 0x04).
 * There is no builder for "write var" (0x05), PLC control, block up/download or anything else, and the socket
 * never leaves this module. test/readonly.test.ts checks the frames and the source.
 *
 * Addresses come from the API in the form `%DB10.DBX4.1:Bool`, `%MW4:Int`, `%I0.0:Bool`, `%DB5.DBB0:Byte[8]`.
 * S7comm is unencrypted and has no login: the CPU must have "Permit access with PUT/GET communication" (S7-1200/1500)
 * and only standard-access DBs can be read.
 */
import { connect as tcpConnect, type Socket } from 'node:net';

export interface S7Address {
  area: 'I' | 'Q' | 'M' | 'DB';
  db: number;
  byte: number;
  bit?: number;
  /** S7 type, e.g. Bool, Int, Real, or Byte for byte arrays. */
  type: string;
  /** Bytes to read (bit reads: 1). */
  length: number;
  /** True for Bool (bit access). */
  isBit: boolean;
  /** Byte arrays: element count. */
  count?: number;
}

export interface S7ReadResult {
  quality: string;
  value: unknown;
}

const AREA_CODE = { I: 0x81, Q: 0x82, M: 0x83, DB: 0x84 } as const;
const TYPE_SIZE: Record<string, number> = {
  Bool: 1, Byte: 1, Char: 1, SInt: 1, USInt: 1,
  Word: 2, Int: 2, UInt: 2, Date: 2, S5Time: 2,
  DWord: 4, DInt: 4, UDInt: 4, Real: 4, Time: 4, Time_Of_Day: 4,
  LReal: 8, LInt: 8, ULInt: 8, LWord: 8,
};

const ADDRESS = /^%(?:(I|Q|M)([BWD])?|DB(\d{1,5})\.DB([XBWD]))(\d{1,6})(?:\.([0-7]))?:([A-Za-z_]+)(?:\[(\d{1,3})\])?$/;

/** Parse an API s7 node id; undefined when malformed or unsupported. */
export function parseS7Address(id: string): S7Address | undefined {
  const m = ADDRESS.exec(id.trim());
  if (!m) return undefined;
  const [, mArea, mWidth, dbNo, dbWidth, byteS, bitS, type, countS] = m;
  const area = (mArea ?? 'DB') as S7Address['area'];
  const width = mArea ? (mWidth ?? 'X') : dbWidth!;
  const byte = Number(byteS);
  if (countS !== undefined) {
    const count = Number(countS);
    if (type !== 'Byte' || count < 1 || count > 200 || width === 'X') return undefined;
    return { area, db: Number(dbNo ?? 0), byte, type, length: count, isBit: false, count };
  }
  const size = TYPE_SIZE[type!];
  if (!size) return undefined;
  if (type === 'Bool') {
    if (width !== 'X' || bitS === undefined) return undefined;
    return { area, db: Number(dbNo ?? 0), byte, bit: Number(bitS), type, length: 1, isBit: true };
  }
  if (width === 'X' || bitS !== undefined) return undefined;
  return { area, db: Number(dbNo ?? 0), byte, type: type!, length: size, isBit: false };
}

// ---------------------------------------------------------------- frames (the only ones this module can send)

const tpkt = (payload: Buffer) => Buffer.concat([Buffer.from([0x03, 0x00, (payload.length + 4) >> 8, (payload.length + 4) & 0xff]), payload]);
const COTP_DT = Buffer.from([0x02, 0xf0, 0x80]);

/** COTP connection request: local TSAP 01.00, remote TSAP 01 (PG) . rack*32+slot, TPDU size 1024. */
export function connectionRequest(rack: number, slot: number): Buffer {
  return tpkt(Buffer.from([0x11, 0xe0, 0x00, 0x00, 0x00, 0x01, 0x00, 0xc0, 0x01, 0x0a, 0xc1, 0x02, 0x01, 0x00, 0xc2, 0x02, 0x01, ((rack & 0x07) << 5) | (slot & 0x1f)]));
}

/** S7 "setup communication" (function 0xF0): one job at a time, PDU 960 requested. */
export function setupCommunication(ref: number): Buffer {
  const header = Buffer.from([0x32, 0x01, 0x00, 0x00, ref >> 8, ref & 0xff, 0x00, 0x08, 0x00, 0x00]);
  const params = Buffer.from([0xf0, 0x00, 0x00, 0x01, 0x00, 0x01, 0x03, 0xc0]);
  return tpkt(Buffer.concat([COTP_DT, header, params]));
}

/** S7 "read var" (function 0x04) for up to 20 items. */
export function readVarRequest(ref: number, items: S7Address[]): Buffer {
  if (!items.length || items.length > 20) throw new Error('read var takes 1..20 items');
  const params = Buffer.alloc(2 + 12 * items.length);
  params[0] = 0x04;
  params[1] = items.length;
  items.forEach((a, i) => {
    const o = 2 + 12 * i;
    const bitAddr = a.byte * 8 + (a.isBit ? (a.bit ?? 0) : 0);
    params.set([0x12, 0x0a, 0x10, a.isBit ? 0x01 : 0x02], o);
    params.writeUInt16BE(a.length, o + 4);
    params.writeUInt16BE(a.area === 'DB' ? a.db : 0, o + 6);
    params[o + 8] = AREA_CODE[a.area];
    params[o + 9] = (bitAddr >> 16) & 0xff;
    params[o + 10] = (bitAddr >> 8) & 0xff;
    params[o + 11] = bitAddr & 0xff;
  });
  const header = Buffer.from([0x32, 0x01, 0x00, 0x00, ref >> 8, ref & 0xff, params.length >> 8, params.length & 0xff, 0x00, 0x00]);
  return tpkt(Buffer.concat([COTP_DT, header, params]));
}

// ---------------------------------------------------------------- decoding

const RETURN_QUALITY: Record<number, string> = {
  0xff: 'Good',
  0x0a: 'Bad_NodeIdUnknown', // object does not exist (e.g. DB missing)
  0x05: 'Bad_NodeIdUnknown', // address out of range
  0x03: 'Bad_UserAccessDenied', // access denied (PUT/GET not permitted, protection level)
  0x06: 'Bad_TypeMismatch',
  0x07: 'Bad_TypeMismatch',
  0x01: 'Bad_DeviceFailure',
};

const DATE_1990 = Date.UTC(1990, 0, 1);
const bcd = (b: number) => (b >> 4) * 10 + (b & 0x0f);

export function decodeValue(a: S7Address, data: Buffer): unknown {
  if (a.count !== undefined) return data.subarray(0, a.count).toString('hex');
  switch (a.type) {
    case 'Bool': return (data[0]! & 0x01) === 1;
    case 'Byte':
    case 'USInt': return data.readUInt8(0);
    case 'SInt': return data.readInt8(0);
    case 'Char': return String.fromCharCode(data[0]!);
    case 'Word':
    case 'UInt': return data.readUInt16BE(0);
    case 'Int': return data.readInt16BE(0);
    case 'Date': return new Date(DATE_1990 + data.readUInt16BE(0) * 86_400_000).toISOString().slice(0, 10);
    case 'S5Time': {
      // time base in bits 12-13 (10 ms, 100 ms, 1 s, 10 s), 3 BCD digits
      const base = [10, 100, 1000, 10_000][(data[0]! >> 4) & 0x03]!;
      return ((data[0]! & 0x0f) * 100 + bcd(data[1]!)) * base;
    }
    case 'DWord':
    case 'UDInt':
    case 'Time_Of_Day': return data.readUInt32BE(0);
    case 'DInt':
    case 'Time': return data.readInt32BE(0);
    case 'Real': return data.readFloatBE(0);
    case 'LReal': return data.readDoubleBE(0);
    case 'LInt': return data.readBigInt64BE(0).toString();
    case 'ULInt':
    case 'LWord': return data.readBigUInt64BE(0).toString();
    default: return null;
  }
}

/** Parse a read-var response into one result per requested item. */
export function parseReadVarResponse(frame: Buffer, items: S7Address[]): S7ReadResult[] {
  const s7 = 7; // TPKT(4) + COTP DT(3)
  if (frame[s7] !== 0x32 || frame[s7 + 1] !== 0x03) throw new Error('Unexpected S7 response');
  const errClass = frame[s7 + 10]!;
  const errCode = frame[s7 + 11]!;
  if (errClass || errCode) throw new Error(`S7 error class 0x${errClass.toString(16)} code 0x${errCode.toString(16)}`);
  const paramLen = frame.readUInt16BE(s7 + 6);
  let o = s7 + 12 + paramLen;
  if (frame[s7 + 12] !== 0x04 || frame[s7 + 13] !== items.length) throw new Error('S7 read response does not match the request');
  return items.map((a, i) => {
    const rc = frame[o]!;
    const ts = frame[o + 1]!;
    const rawLen = frame.readUInt16BE(o + 2);
    const len = ts === 0x03 || ts === 0x04 || ts === 0x05 ? Math.ceil(rawLen / 8) : rawLen;
    const data = frame.subarray(o + 4, o + 4 + len);
    o += 4 + len + (len % 2 && i < items.length - 1 ? 1 : 0);
    const quality = RETURN_QUALITY[rc] ?? 'Bad_UnexpectedError';
    if (quality !== 'Good') return { quality, value: null };
    if (data.length < (a.isBit ? 1 : a.length)) return { quality: 'Bad_DataLost', value: null };
    return { quality, value: decodeValue(a, data) };
  });
}

/** Split items into read-var requests that fit the negotiated PDU (request and response). */
export function planReads(items: S7Address[], pdu: number): S7Address[][] {
  const out: S7Address[][] = [];
  let cur: S7Address[] = [];
  let resp = 14;
  for (const a of items) {
    const need = 4 + a.length + (a.length % 2);
    const reqFits = 12 + 12 * (cur.length + 1) <= pdu;
    if (cur.length && (cur.length >= 20 || !reqFits || resp + need > pdu)) {
      out.push(cur);
      cur = [];
      resp = 14;
    }
    cur.push(a);
    resp += need;
  }
  if (cur.length) out.push(cur);
  return out;
}

// ---------------------------------------------------------------- connection

export interface S7Connection {
  readonly pduSize: number;
  /** Read values; one result per address, in order. */
  read(items: S7Address[]): Promise<S7ReadResult[]>;
  close(): Promise<void>;
  onLost(cb: (reason: string) => void): void;
}

export async function connectS7ReadOnly(opts: { host: string; port?: number; rack: number; slot: number; timeoutMs?: number }): Promise<S7Connection> {
  const timeoutMs = opts.timeoutMs ?? 5000;
  const sock: Socket = tcpConnect({ host: opts.host, port: opts.port ?? 102 });
  sock.setNoDelay(true);
  let buf = Buffer.alloc(0);
  let waiter: { resolve: (f: Buffer) => void; reject: (e: Error) => void; timer: NodeJS.Timeout } | undefined;
  let lost: ((reason: string) => void) | undefined;
  let closed = false;
  const failWaiter = (e: Error) => {
    if (!waiter) return;
    clearTimeout(waiter.timer);
    const w = waiter;
    waiter = undefined;
    w.reject(e);
  };
  sock.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 4) {
      const len = buf.readUInt16BE(2);
      if (buf[0] !== 0x03 || len < 7) {
        sock.destroy(new Error('Invalid TPKT frame from the CPU'));
        return;
      }
      if (buf.length < len) break;
      const frame = buf.subarray(0, len);
      buf = buf.subarray(len);
      if (waiter) {
        clearTimeout(waiter.timer);
        const w = waiter;
        waiter = undefined;
        w.resolve(frame);
      }
    }
  });
  sock.on('error', (e) => failWaiter(e));
  sock.on('close', () => {
    failWaiter(new Error('connection closed'));
    if (!closed) lost?.('connection closed');
    closed = true;
  });

  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`No answer from ${opts.host}:${opts.port ?? 102}`)), timeoutMs);
    sock.once('connect', () => {
      clearTimeout(t);
      resolve();
    });
    sock.once('error', (e) => {
      clearTimeout(t);
      reject(e);
    });
  });

  // One job at a time (the CPU granted max 1 parallel job).
  let chain: Promise<unknown> = Promise.resolve();
  const exchange = (frame: Buffer): Promise<Buffer> => {
    const p = chain.then(
      () =>
        new Promise<Buffer>((resolve, reject) => {
          if (closed) return reject(new Error('connection closed'));
          waiter = { resolve, reject, timer: setTimeout(() => failWaiter(new Error('S7 request timed out')), timeoutMs) };
          sock.write(frame); // only frames built above: COTP CR, setup communication, read var
        }),
    );
    chain = p.catch(() => undefined);
    return p;
  };

  try {
    const cc = await exchange(connectionRequest(opts.rack, opts.slot));
    if (cc[5] !== 0xd0) throw new Error(`CPU refused the connection (rack ${opts.rack}, slot ${opts.slot})`);
    const setup = await exchange(setupCommunication(1));
    if (setup[7] !== 0x32 || setup[8] !== 0x03 || setup[17] || setup[18]) throw new Error('CPU refused S7 communication setup');
    const pduSize = setup.readUInt16BE(7 + 12 + 6);
    let ref = 1;
    const conn: S7Connection = {
      pduSize,
      async read(items) {
        const out: S7ReadResult[] = [];
        for (const group of planReads(items, pduSize)) {
          ref = (ref % 0xfff0) + 1;
          out.push(...parseReadVarResponse(await exchange(readVarRequest(ref, group)), group));
        }
        return out;
      },
      async close() {
        closed = true;
        sock.destroy();
      },
      onLost(cb) {
        lost = cb;
      },
    };
    return Object.freeze(conn);
  } catch (err) {
    closed = true;
    sock.destroy();
    throw err;
  }
}
