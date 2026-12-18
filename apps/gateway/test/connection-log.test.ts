/**
 * The connection log against the simulator: what the server granted on connect, and on a drop how long the
 * connection lasted and when the last value came (to tell a session timeout from a channel or network problem).
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { GatewayInstructions } from '@technician/api-contract';
import { startPlcSim } from '../../plcsim/src/server.js';
import { PlcLink } from '../src/plc.js';
import { TEST_PKI, freePort } from './helpers.js';

describe('PLC connection log', () => {
  it('logs the granted session and subscription on connect and the durations on a drop', async () => {
    const sim = await startPlcSim({ port: await freePort(), pkiDir: join(TEST_PKI, 'server'), password: 'pw-test' });
    const lines: string[] = [];
    const link = new PlcLink({ pkiDir: join(TEST_PKI, 'gateway'), password: 'pw-test', onSample: () => undefined, onEvent: () => undefined, log: (m) => lines.push(m) });
    const d: GatewayInstructions = {
      ackSeq: 0,
      endpointUrl: sim.endpointUrl,
      username: 'technician-ro',
      samplingMs: 200,
      nodes: [{ nodeId: 'ns=3;s="Motor_Run"', key: 'tag:Motor_Run' }],
      enabled: true,
    };
    try {
      await link.reconcile(d); // channel only: the certificate is not approved yet
      await link.reconcile({ ...d, approvedThumbprint: link.certificate!.thumbprint });
      expect(link.state).toBe('connected');
      const text = lines.join('\n');
      expect(text).toContain(`plc: secure channel open to ${sim.endpointUrl}`);
      expect(text).toMatch(/plc: session open: session timeout \d+ ms/);
      expect(text).toMatch(/plc: subscription granted: publishing \d+ ms, keepalive every \d+ publishes, lifetime \d+ publishes \(\d+ s\)/);
      expect(text).toContain('plc: monitoring 1 items (0 not found)');

      await new Promise((r) => setTimeout(r, 500));
      await sim.stop();
      await new Promise((r) => setTimeout(r, 3000));
      expect(lines.join('\n')).toMatch(/plc: connection (lost|closed[^\n]*) after \d+ s \(session open for \d+ s, last value \d+ s ago, 1 items\)/);
    } finally {
      await link.teardown();
      await sim.stop().catch(() => undefined);
    }
    console.log(lines.join('\n'));
  });
});
