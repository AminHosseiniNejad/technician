import { describe, expect, it } from 'vitest';
import type { GatewayInstructions } from '@technician/api-contract';
import type { ReadResult } from '../src/opcua/readOnlySession.js';
import { PlcLink } from '../src/plc.js';

/**
 * The OPC UA server sends a new monitored item's current value as its first notification, and that can arrive
 * before the create call returns. A constant value (limit, setpoint) never sends a second one, so the gateway
 * must accept that first notification. This stand-in subscription always delivers it before confirming, which
 * is the race that left a constant HMI value without a value (found by the v0.7 HMI live test).
 */
describe('PlcLink.syncNodes', () => {
  it('keeps the first value of a new item even when it arrives before the item is confirmed', async () => {
    const samples: { key: string; value: unknown }[] = [];
    const link = new PlcLink({ pkiDir: '', password: '', onSample: (_id, key, r) => samples.push({ key, value: r.value }), onEvent: () => undefined });

    const session = {
      read: async (items: { nodeId: string; attribute: string }[]): Promise<ReadResult[]> =>
        items.map((i) => (i.attribute === 'NodeClass' ? { quality: 'Good', value: 2 } : { quality: 'Good', value: 1 /* read only */ })),
    };
    const sub = {
      monitor: async (nodeIds: string[], _ms: number, onChange: (nodeId: string, r: ReadResult) => void) => {
        for (const id of nodeIds) onChange(id, { quality: 'Good', value: id.includes('Max_Level') ? 95 : 1 }); // before confirming
        await Promise.resolve();
        return nodeIds.map((nodeId) => ({ nodeId, quality: 'Good' }));
      },
      unmonitor: async () => undefined,
    };
    const internals = link as unknown as { session: unknown; sub: unknown; syncNodes(d: GatewayInstructions, ms: number): Promise<void> };
    internals.session = session;
    internals.sub = sub;

    const d = {
      nodes: [
        { nodeId: 'ns=3;s="Plant_Data"."Limits"."Max_Level"', key: 'db:Plant_Data.Limits.Max_Level' },
        { nodeId: 'ns=3;s="Motor_Run"', key: 'tag:Motor_Run' },
      ],
    } as unknown as GatewayInstructions;
    await internals.syncNodes(d, 1000);

    expect(samples).toEqual([
      { key: 'db:Plant_Data.Limits.Max_Level', value: 95 },
      { key: 'tag:Motor_Run', value: 1 },
    ]);
    expect(link.subscribedItems).toBe(2);
    expect(link.nodes.get('ns=3;s="Plant_Data"."Limits"."Max_Level"')?.value).toBe(95);
  });

  it('still ignores notifications for items that were removed', async () => {
    const samples: string[] = [];
    let late: ((nodeId: string, r: ReadResult) => void) | undefined;
    const link = new PlcLink({ pkiDir: '', password: '', onSample: (_id, key) => samples.push(key), onEvent: () => undefined });
    const internals = link as unknown as { session: unknown; sub: unknown; syncNodes(d: GatewayInstructions, ms: number): Promise<void> };
    internals.session = { read: async (items: unknown[]) => items.map(() => ({ quality: 'Good', value: 1 })) };
    internals.sub = {
      monitor: async (nodeIds: string[], _ms: number, onChange: (nodeId: string, r: ReadResult) => void) => {
        late = onChange;
        return nodeIds.map((nodeId) => ({ nodeId, quality: 'Good' }));
      },
      unmonitor: async () => undefined,
    };
    const node = { nodeId: 'ns=3;s="Motor_Run"', key: 'tag:Motor_Run' };
    await internals.syncNodes({ nodes: [node] } as unknown as GatewayInstructions, 1000);
    await internals.syncNodes({ nodes: [] } as unknown as GatewayInstructions, 1000);
    late!(node.nodeId, { quality: 'Good', value: 0 }); // a notification still in flight after removal
    expect(samples).toEqual([]);
    expect(link.subscribedItems).toBe(0);
  });
});
