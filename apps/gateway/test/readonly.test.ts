/**
 * Read-only enforcement: the gateway must never be able to change a PLC value.
 * 1. Source scan of every .ts file in apps/gateway/src.
 * 2. The runtime wrapper objects expose no write / call / method / history functions.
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
      text.split('\n').forEach((line, i) => {
        for (const re of FORBIDDEN_CALLS) if (re.test(line)) hits.push(`${relative(SRC, f)}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(hits).toEqual([]);
  });

  it('only readOnlySession.ts imports node-opcua, and nothing named write/call', () => {
    const hits: string[] = [];
    const importRe = /import\s+(?:type\s+)?([\s\S]*?)\s+from\s+['"](node-opcua[^'"]*)['"]/g;
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      const rel = relative(SRC, f);
      for (const m of text.matchAll(importRe)) {
        const names = m[1];
        if (/write|call/i.test(names) || /write|call/i.test(m[2])) hits.push(`${rel}: imports ${names.replace(/\s+/g, ' ')} from ${m[2]}`);
        if (rel !== WRAPPER && rel.split(sep).join('/') !== 'opcua/readOnlySession.ts') hits.push(`${rel}: imports ${m[2]} outside the wrapper`);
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
      const session = await conn.openSession('technician-ro', 'pw-test');
      const sub = await session.createSubscription(200);
      for (const o of [conn, session, sub]) {
        expect(Object.isFrozen(o)).toBe(true);
        expect(allKeys(o).filter((k) => FORBIDDEN_KEY.test(k))).toEqual([]);
      }
      expect(allKeys(session).sort()).toEqual(['browse', 'close', 'createSubscription', 'read']);
      expect(allKeys(sub).sort()).toEqual(['monitor', 'monitorEvents', 'terminate', 'unmonitor']);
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
