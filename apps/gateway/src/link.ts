/** What the gateway needs from a PLC link, whatever the protocol (OPC UA: plc.ts, Web API / S7comm: pollLink.ts). */
import type { ConnectionState, GatewayInstructions, GatewayStatus } from '@technician/api-contract';
import type { NodeView } from './plc.js';

export interface Link {
  state: ConnectionState;
  error?: string;
  endpointUrl?: string;
  certificate?: NonNullable<GatewayStatus['serverCertificate']>;
  certificateExpiresSoon: boolean;
  missingNodes: Set<string>;
  writableNodes: Set<string>;
  overload: boolean;
  /** Protocol notes for the status (GatewayStatus.warnings). */
  warnings?: string[];
  readonly nodes: Map<string, NodeView>;
  readonly subscribedItems: number;
  setStopped(stopped: boolean): void;
  reconcile(desired?: GatewayInstructions): Promise<void>;
  close(): Promise<void>;
}
