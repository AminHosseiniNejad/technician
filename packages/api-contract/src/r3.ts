/**
 * R3 contract: read-only online add-on for S7-1500 (F5 OPC UA, F2 diagnostics/alarms, F4 watch tables, F3 trends).
 *
 * Architecture:
 *   PLC (OPC UA server, SignAndEncrypt) <-- read/subscribe only -- gateway (apps/gateway, on the plant network)
 *   gateway --HTTPS push (store-and-forward, gateway token)--> API --SSE--> web app
 * The gateway opens the only connection to the PLC. Its OPC UA wrapper exposes no write, call or
 * method-invocation function at all (checked by a test that greps the built code); the API and the web
 * app have no route that can change a PLC value. Fail-safe data is shown read-only like everything else.
 *
 * Simulator for development and CI: apps/plcsim, an OPC UA server shaped like an S7-1500
 * (namespace "http://www.siemens.com/simatic-s7-opcua", node ids `ns=3;s="DB".member` / `ns=3;s="Tag"`)
 * serving the demo machine's tags with a simple process simulation. Never used against a real plant.
 */

// ================================================================ connection (admin)

export type SecurityMode = 'SignAndEncrypt'; // the only allowed mode
export type ConnectionState = 'disabled' | 'waiting-for-gateway' | 'connecting' | 'connected' | 'error' | 'stopped-locally';

/**
 * Per machine: one PLC endpoint served by one gateway.
 * GET /api/machines/:machineId/online -> OnlineConfig | 404 (none)
 * PUT /api/machines/:machineId/online (admin) body OnlineConfigInput -> OnlineConfig
 *   Creating it returns gatewayToken ONCE (store it in the gateway's config); later reads never show it.
 * POST /api/machines/:machineId/online/rotate-token (admin) -> { gatewayToken }
 * DELETE /api/machines/:machineId/online (admin) -> 204 (stored samples are kept until retention)
 */
export interface OnlineConfigInput {
  enabled: boolean;
  /** opc.tcp://host:4840 */
  endpointUrl: string;
  /** OPC UA user (read-only user on the CPU). Password is stored in the gateway config, never in the API. */
  username?: string;
  /** Sampling for live views and trends, ms (default 1000, min 100). */
  samplingMs?: number;
  /** Max subscribed items per CPU (session/item budget from the data sheet; default 200). */
  maxItems?: number;
  /** Raw sample retention in days (7..30, default 7). */
  retentionDays?: number;
  /** Program version the node mapping uses; latest when omitted. */
  versionId?: string;
}
export interface OnlineConfig extends OnlineConfigInput {
  machineId: string;
  securityMode: SecurityMode;
  gatewayId: string;
  gatewayToken?: string; // only in the create / rotate response
  status: GatewayStatus;
}

/** Reported by the gateway on every push/poll; shown to admins and technicians. */
export interface GatewayStatus {
  state: ConnectionState;
  lastSeenAt?: string;
  gatewayVersion?: string;
  /** Server certificate thumbprint the gateway pinned (trust on first use only after admin approval). */
  serverCertificate?: { thumbprint: string; subject: string; notAfter: string; approved: boolean };
  /** True when the certificate expires within 60 days. */
  certificateExpiresSoon?: boolean;
  /** Nodes the gateway could not find online (export vs online check). */
  missingNodes: string[];
  /** Nodes whose UserAccessLevel includes CurrentWrite for our user: the CPU allows writes we never use. */
  writableNodes: string[];
  subscribedItems: number;
  /** Server reported Bad_TooManyMonitoredItems / Good_Overload etc.; gateway backed off. */
  overload?: boolean;
  /** Samples buffered locally, not yet delivered (store-and-forward). */
  backlog: number;
  error?: string;
}

/**
 * Approve the pinned server certificate: PUT /api/machines/:machineId/online/certificate (admin)
 * body { thumbprint: string | null } -> OnlineConfig (null revokes). Until approved the gateway does not read values.
 */

// ================================================================ gateway <-> API (machine-to-machine)

/**
 * Authorization: Bearer <gatewayToken>. Only these two routes accept a gateway token; user sessions cannot call them.
 * POST /api/gateway/sync body GatewaySync -> GatewayInstructions
 *   Called every 1-2 s. Delivers status + buffered samples/events (at most 5,000 per call, oldest first);
 *   the response says which nodes to subscribe now (interest from open web views + trends + alarm cones).
 *   The API acknowledges by sequence number; the gateway drops delivered rows only after the ack.
 */
export interface GatewaySync {
  gatewayId: string;
  gatewayVersion: string;
  status: GatewayStatus;
  /** Monotonic per gateway. */
  fromSeq: number;
  samples: LiveSample[];
  events: PlcEvent[];
}
export interface GatewayInstructions {
  ackSeq: number;
  endpointUrl: string;
  username?: string;
  samplingMs: number;
  approvedThumbprint?: string;
  /** Node ids to monitor, already capped at maxItems (priority: open views > trends > alarm cones). */
  nodes: { nodeId: string; key: string }[];
  /** Admin disabled the connection: disconnect. */
  enabled: boolean;
}

/** One value. `key` = XrefKey of the program model (tag:Name, db:DB.member). */
export interface LiveSample {
  seq: number;
  key: string;
  /** PLC/source timestamp and gateway receive timestamp, both ISO. */
  sourceTime?: string;
  serverTime: string;
  value: boolean | number | string | null;
  /** OPC UA status code name: Good, Bad_NodeIdUnknown, Uncertain_... */
  quality: string;
}

/** Alarms and diagnostics from the PLC (OPC UA events: Program_Alarm, ProDiag, system diagnostics). */
export interface PlcEvent {
  seq: number;
  kind: 'alarm' | 'diagnostic';
  id: string; // alarm id / event id
  text: string;
  severity?: number;
  state?: 'raised' | 'cleared' | 'acked';
  sourceTime: string;
  serverTime: string;
  /** Hardware item the event concerns (from the AML device tree), when known. */
  hardwareId?: string;
}

// ================================================================ web app (user sessions)

/**
 * Live values for the code viewer and watch tables:
 * GET /api/machines/:machineId/live?keys=tag:A,db:DB1.x  (text/event-stream)
 *   Registers interest while the stream is open (the gateway subscribes), sends a `values` event with
 *   LiveValue[] on change (at most every 250 ms) and a `status` event with GatewayStatus every 5 s.
 *   Keys not mapped to a node come back with quality 'Bad_NotMapped'.
 * GET /api/machines/:machineId/live/snapshot?keys=... -> LiveValue[] (last known, no subscription)
 */
export interface LiveValue {
  key: string;
  value: boolean | number | string | null;
  quality: string;
  sourceTime?: string;
  /** Age in ms when sent. Views grey out values older than 3x sampling. */
  ageMs: number;
}

/** Node mapping: GET /api/machines/:machineId/online/nodes -> NodeMapping[] (all tags/DB members with a node id) */
export interface NodeMapping {
  key: string;
  label: string;
  nodeId: string;
  datatype: string;
  /** Present in the last export-vs-online check. */
  online?: boolean;
}

// ---------------------------------------------------------------- watch tables (F4)

/**
 * GET /api/machines/:machineId/watch-tables -> WatchTable[]
 * POST /api/machines/:machineId/watch-tables body { name, keys } -> 201 WatchTable
 * PUT /api/watch-tables/:id body { name, keys } -> WatchTable
 * DELETE /api/watch-tables/:id -> 204
 * POST /api/machines/:machineId/watch-tables/from-xref body { name, key } -> 201 WatchTable
 *   (the operand plus everything in its condition cone's leaves, max 30)
 * Imported TIA watch tables: POST multipart "file" (SimaticML .xml watch table export) -> 201 WatchTable
 */
export interface WatchTable {
  id: string;
  machineId: string;
  name: string;
  keys: { key: string; label: string; format?: 'auto' | 'bool' | 'dec' | 'hex' | 'bin' | 'real' }[];
  createdByName: string;
  updatedAt: string;
}

// ---------------------------------------------------------------- trends (F3)

/**
 * POST /api/machines/:machineId/trends body { key, samplingMs?, deadband? } -> 201 TrendDef (checks the node exists online)
 * GET /api/machines/:machineId/trends -> TrendDef[]
 * DELETE /api/trends/:id -> 204
 * GET /api/machines/:machineId/samples?keys=a,b&from=ISO&to=ISO&maxPoints=2000 -> SampleSeries[]
 *   (min/max-per-bucket downsampling so short pulses stay visible)
 * GET /api/machines/:machineId/samples.csv?keys=..&from&to -> text/csv
 * Note shown in the UI: pulses shorter than the sampling interval are invisible.
 */
export interface TrendDef {
  id: string;
  machineId: string;
  key: string;
  label: string;
  samplingMs: number;
  deadband?: number;
  createdByName: string;
  createdAt: string;
}
export interface SampleSeries {
  key: string;
  label: string;
  points: { t: string; v: number | boolean | null; min?: number; max?: number }[];
}

// ---------------------------------------------------------------- diagnostics and alarms (F2)

/**
 * GET /api/machines/:machineId/online/events?kind=alarm|diagnostic&from&to&limit=500 -> PlcEvent[] newest first
 * GET /api/machines/:machineId/online/device-tree -> DeviceNode[] (hardware from the export with current fault state)
 */
export interface DeviceNode {
  hardwareId: string;
  name: string;
  type: string;
  parentId?: string;
  /** Active diagnostic events for this item. */
  faults: PlcEvent[];
  state: 'ok' | 'fault' | 'unknown';
}
