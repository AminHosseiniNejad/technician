import { createServer, type Server } from 'node:http';
import { createServer as netServer } from 'node:net';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GatewayInstructions, GatewaySync, LiveSample, PlcEvent } from '@technician/api-contract';
import { Gateway } from '../src/gateway.js';

export const TEST_PKI = join(tmpdir(), 'technician-test-pki');

export function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = netServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => resolve(p));
    });
  });
}

/** A minimal stand-in for apps/api's POST /api/gateway/sync. */
export class FakeApi {
  server!: Server;
  url = '';
  token = 'gw-token-test';
  /** 'ok' or an HTTP status to answer with (e.g. 503). */
  mode: 'ok' | number = 'ok';
  instructions: Omit<GatewayInstructions, 'ackSeq'>;
  samples: LiveSample[] = [];
  events: PlcEvent[] = [];
  syncs: GatewaySync[] = [];
  ackSeq = 0;
  duplicates = 0;
  unauthorized = 0;
  private seen = new Set<number>();

  constructor(instructions: Omit<GatewayInstructions, 'ackSeq'>) {
    this.instructions = instructions;
  }

  get last(): GatewaySync | undefined {
    return this.syncs[this.syncs.length - 1];
  }

  async start() {
    this.server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        if (req.method !== 'POST' || req.url !== '/api/gateway/sync') return void res.writeHead(404).end();
        if (req.headers.authorization !== `Bearer ${this.token}`) {
          this.unauthorized++;
          return void res.writeHead(401).end();
        }
        if (this.mode !== 'ok') return void res.writeHead(this.mode).end();
        const sync = JSON.parse(body) as GatewaySync;
        this.syncs.push(sync);
        for (const r of [...sync.samples, ...sync.events]) {
          if (r.seq <= this.ackSeq || this.seen.has(r.seq)) this.duplicates++;
          this.seen.add(r.seq);
        }
        this.samples.push(...sync.samples.filter((s) => s.seq > this.ackSeq));
        this.events.push(...sync.events.filter((s) => s.seq > this.ackSeq));
        const maxSeq = Math.max(this.ackSeq, ...sync.samples.map((s) => s.seq), ...sync.events.map((e) => e.seq));
        this.ackSeq = maxSeq;
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...this.instructions, ackSeq: this.ackSeq }));
      });
    });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', () => r()));
    this.url = `http://127.0.0.1:${(this.server.address() as { port: number }).port}`;
    return this;
  }

  stop() {
    return new Promise<void>((r) => this.server.close(() => r()));
  }
}

export function makeGateway(api: FakeApi, opts: { password?: string } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'technician-gw-'));
  return new Gateway(
    {
      apiUrl: api.url,
      gatewayId: 'gw-test',
      gatewayToken: api.token,
      opcuaPassword: opts.password ?? 'pw-test',
      dataDir,
      port: 0,
      localStopFile: join(dataDir, 'STOP'),
      pkiDir: join(TEST_PKI, 'gateway'),
      syncIntervalMs: 200,
      maxBackoffMs: 400,
    },
    () => undefined,
  );
}

export async function waitFor<T>(fn: () => T | undefined | false | null, timeoutMs = 15_000, label = 'condition'): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
