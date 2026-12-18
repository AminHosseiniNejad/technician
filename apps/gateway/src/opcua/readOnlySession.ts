/**
 * THE ONLY MODULE OF THE GATEWAY THAT TOUCHES node-opcua.
 *
 * It wraps the node-opcua client and session and exposes read-only operations only:
 *   connect (SignAndEncrypt + Basic256Sha256, username/password), server certificate,
 *   browse, read (attributes), createSubscription -> monitor (data changes) / monitorEvents, close.
 * There is deliberately no function here that writes a value, calls a method or updates history,
 * and the node-opcua session object itself never leaves this module.
 * test/readonly.test.ts scans the source and the runtime objects to keep it that way.
 */
import { mkdirSync } from 'node:fs';
import {
  AttributeIds,
  ClientMonitoredItem,
  MessageSecurityMode,
  OPCUAClient,
  SecurityPolicy,
  TimestampsToReturn,
  UserTokenType,
  constructEventFilter,
  type ClientSession,
  type ClientSubscription,
  type DataValue,
  type Variant,
} from 'node-opcua-client';
import { OPCUACertificateManager } from 'node-opcua-certificate-manager';

/** Attributes the gateway may read. */
export type ReadAttribute = 'Value' | 'NodeClass' | 'BrowseName' | 'UserAccessLevel' | 'AccessLevel';

export interface ReadResult {
  /** OPC UA status code name, contract style: Good, Bad_NodeIdUnknown ... */
  quality: string;
  value: unknown;
  sourceTime?: Date;
}

export interface BrowseRef {
  nodeId: string;
  browseName: string;
  nodeClass: string;
}

export interface MonitorResult {
  nodeId: string;
  /** Good when the monitored item was created. */
  quality: string;
}

export interface EventFields {
  eventType?: string;
  sourceName?: string;
  time?: Date;
  receiveTime?: Date;
  message?: string;
  severity?: number;
  conditionName?: string;
  activeState?: boolean;
  ackedState?: boolean;
  eventId?: string;
}

export interface ReadOnlySubscription {
  /** Create data-change monitored items; one result per node in order. */
  monitor(
    nodeIds: string[],
    samplingMs: number,
    onChange: (nodeId: string, r: ReadResult) => void,
  ): Promise<MonitorResult[]>;
  /** Stop monitoring the given nodes. */
  unmonitor(nodeIds: string[]): Promise<void>;
  /** Alarms / diagnostics: event monitored item on the Server object (i=2253). */
  monitorEvents(onEvent: (e: EventFields) => void): Promise<string>;
  /** What the server granted (revised values), for the connection log. */
  readonly granted: { publishingIntervalMs: number; lifetimeCount: number; maxKeepAliveCount: number };
  terminate(): Promise<void>;
}

export interface ReadOnlySession {
  browse(nodeId: string): Promise<BrowseRef[]>;
  read(items: { nodeId: string; attribute: ReadAttribute }[]): Promise<ReadResult[]>;
  createSubscription(publishingIntervalMs: number): Promise<ReadOnlySubscription>;
  /** Session timeout the server granted (ms). */
  readonly sessionTimeoutMs: number;
  close(): Promise<void>;
}

export interface ReadOnlyConnection {
  /** DER of the certificate the secure channel was opened with. */
  serverCertificate(): Buffer | undefined;
  /** Create the user session (only after the certificate was approved). */
  openSession(username: string, password: string): Promise<ReadOnlySession>;
  onLost(cb: (reason: string) => void): void;
  /** Diagnostic lines about the channel, session and subscription (token renewal, keepalive, status changes). */
  onNote(cb: (note: string) => void): void;
  close(): Promise<void>;
}

export interface ConnectOptions {
  endpointUrl: string;
  /** Client certificate store (created on first use). */
  pkiDir: string;
  timeoutMs?: number;
}

/** "BadNodeIdUnknown" -> "Bad_NodeIdUnknown", "GoodOverload" -> "Good_Overload". */
export function qualityName(name: string | undefined): string {
  if (!name) return 'Bad';
  const m = /^(Good|Bad|Uncertain)(.+)$/.exec(name);
  return m ? `${m[1]}_${m[2]}` : name;
}

function toResult(dv: DataValue): ReadResult {
  return {
    quality: qualityName(dv.statusCode?.name),
    value: dv.value?.value ?? null,
    sourceTime: dv.sourceTimestamp ?? undefined,
  };
}

const ATTR: Record<ReadAttribute, number> = {
  Value: AttributeIds.Value,
  NodeClass: AttributeIds.NodeClass,
  BrowseName: AttributeIds.BrowseName,
  UserAccessLevel: AttributeIds.UserAccessLevel,
  AccessLevel: AttributeIds.AccessLevel,
};

const EVENT_FIELDS = [
  'EventId',
  'EventType',
  'SourceName',
  'Time',
  'ReceiveTime',
  'Message',
  'Severity',
  'ConditionName',
  'ActiveState.Id',
  'AckedState.Id',
];

function eventFields(values: Variant[]): EventFields {
  const v = (i: number) => values[i]?.value;
  const eid = v(0);
  const msg = v(5) as { text?: string } | string | null;
  return {
    eventId: Buffer.isBuffer(eid) ? eid.toString('hex') : eid != null ? String(eid) : undefined,
    eventType: v(1) != null ? String(v(1)) : undefined,
    sourceName: (v(2) as string) ?? undefined,
    time: (v(3) as Date) ?? undefined,
    receiveTime: (v(4) as Date) ?? undefined,
    message: typeof msg === 'string' ? msg : (msg?.text ?? undefined),
    severity: typeof v(6) === 'number' ? (v(6) as number) : undefined,
    conditionName: (v(7) as string) ?? undefined,
    activeState: typeof v(8) === 'boolean' ? (v(8) as boolean) : undefined,
    ackedState: typeof v(9) === 'boolean' ? (v(9) as boolean) : undefined,
  };
}

function wrapSubscription(sub: ClientSubscription, note: (s: string) => void): ReadOnlySubscription {
  sub.on('status_changed', (code) => note(`subscription status changed: ${code.toString()}`));
  sub.on('terminated', () => note('subscription terminated'));
  sub.on('internal_error', (err) => note(`subscription error: ${err.message}`));
  const items = new Map<string, ClientMonitoredItem>();
  const createItem = (
    itemToMonitor: { nodeId: string; attributeId: number },
    params: Record<string, unknown>,
  ): Promise<{ item: ClientMonitoredItem; quality: string }> =>
    new Promise((resolve) => {
      const item = ClientMonitoredItem.create(sub, itemToMonitor, params, TimestampsToReturn.Both);
      let done = false;
      const finish = (quality: string) => {
        if (done) return;
        done = true;
        resolve({ item, quality });
      };
      item.once('initialized', () => finish('Good'));
      item.once('err', (msg: unknown) => {
        const text = String((msg as Error)?.message ?? msg);
        const m = /(Bad[A-Za-z]+|Good[A-Za-z]+)/.exec(text);
        finish(m ? qualityName(m[1]) : `Bad_${text}`);
      });
    });

  return Object.freeze({
    async monitor(nodeIds, samplingMs, onChange) {
      const results = await Promise.all(
        nodeIds.map(async (nodeId) => {
          const { item, quality } = await createItem(
            { nodeId, attributeId: AttributeIds.Value },
            { samplingInterval: samplingMs, discardOldest: true, queueSize: 10 },
          );
          if (quality === 'Good') {
            items.set(nodeId, item);
            item.on('changed', (dv: DataValue) => onChange(nodeId, toResult(dv)));
          }
          return { nodeId, quality };
        }),
      );
      return results;
    },
    async unmonitor(nodeIds) {
      await Promise.all(
        nodeIds.map(async (id) => {
          const item = items.get(id);
          items.delete(id);
          if (item) await item.terminate().catch(() => undefined);
        }),
      );
    },
    async monitorEvents(onEvent) {
      const { item, quality } = await createItem(
        { nodeId: 'i=2253', attributeId: AttributeIds.EventNotifier },
        { samplingInterval: 0, discardOldest: true, queueSize: 1000, filter: constructEventFilter(EVENT_FIELDS) },
      );
      if (quality === 'Good') item.on('changed', (values: unknown) => onEvent(eventFields(values as Variant[])));
      return quality;
    },
    granted: { publishingIntervalMs: sub.publishingInterval, lifetimeCount: sub.lifetimeCount, maxKeepAliveCount: sub.maxKeepAliveCount },
    async terminate() {
      items.clear();
      await sub.terminate().catch(() => undefined);
    },
  } satisfies ReadOnlySubscription);
}

function wrapSession(session: ClientSession, note: (s: string) => void): ReadOnlySession {
  session.on('keepalive_failure', () => note('session keepalive failed'));
  session.on('session_closed', (code) => note(`session closed by the client stack: ${code.toString()}`));
  session.on('session_restored', () => note('session restored'));
  return Object.freeze({
    async browse(nodeId) {
      const r = await session.browse(nodeId);
      return (r.references ?? []).map((ref) => ({
        nodeId: ref.nodeId.toString(),
        browseName: ref.browseName.name ?? '',
        nodeClass: String(ref.nodeClass),
      }));
    },
    async read(list) {
      if (!list.length) return [];
      const dvs = await session.read(list.map((i) => ({ nodeId: i.nodeId, attributeId: ATTR[i.attribute] })));
      return dvs.map(toResult);
    },
    async createSubscription(publishingIntervalMs) {
      const sub = await session.createSubscription2({
        requestedPublishingInterval: publishingIntervalMs,
        requestedLifetimeCount: 120,
        requestedMaxKeepAliveCount: 10,
        maxNotificationsPerPublish: 5000,
        publishingEnabled: true,
        priority: 10,
      });
      return wrapSubscription(sub, note);
    },
    sessionTimeoutMs: session.timeout,
    async close() {
      await session.close().catch(() => undefined);
    },
  } satisfies ReadOnlySession);
}

/**
 * Open the secure channel (SignAndEncrypt, Basic256Sha256) without a user session.
 * The caller checks serverCertificate() against the pinned thumbprint before openSession(),
 * so the password is only ever sent over a channel to the approved server.
 */
export async function connectReadOnly(opts: ConnectOptions): Promise<ReadOnlyConnection> {
  mkdirSync(opts.pkiDir, { recursive: true });
  const clientCertificateManager = new OPCUACertificateManager({
    rootFolder: opts.pkiDir,
    // the gateway does its own pinning (admin approval of the thumbprint), see gateway/plc.ts
    automaticallyAcceptUnknownCertificate: true,
  });
  await clientCertificateManager.initialize();
  const client = OPCUAClient.create({
    applicationName: 'Technician Gateway',
    applicationUri: 'urn:technician:gateway',
    securityMode: MessageSecurityMode.SignAndEncrypt,
    securityPolicy: SecurityPolicy.Basic256Sha256,
    endpointMustExist: false,
    keepSessionAlive: true,
    requestedSessionTimeout: 60_000,
    clientCertificateManager,
    connectionStrategy: { maxRetry: 0, initialDelay: 500, maxDelay: 2000 },
    transportTimeout: opts.timeoutMs ?? 10_000,
  });
  const lost: ((reason: string) => void)[] = [];
  const notes: ((note: string) => void)[] = [];
  let closed = false;
  const fireLost = (reason: string) => {
    if (closed) return;
    for (const cb of lost) cb(reason);
  };
  const note = (s: string) => {
    if (!closed) for (const cb of notes) cb(s);
  };
  client.on('connection_lost', () => fireLost('connection lost'));
  client.on('close', (err) => fireLost(err ? `connection closed: ${err.message}` : 'connection closed'));
  client.on('abort', () => note('the server aborted the connection'));
  client.on('start_reconnection', (err) => note(`reconnection started${err ? `: ${err.message}` : ''}`));
  client.on('timed_out_request', (req) => note(`request timed out: ${req.constructor.name}`));
  client.on('lifetime_75', (token) => note(`secure channel token ${token.tokenId} at 75 % of its ${token.revisedLifetime} ms lifetime; renewing`));
  client.on('security_token_renewed', (_ch, token) => note(`secure channel token renewed (token ${token.tokenId}, lifetime ${token.revisedLifetime} ms)`));
  try {
    await client.connect(opts.endpointUrl);
  } catch (err) {
    closed = true;
    await client.disconnect().catch(() => undefined);
    await clientCertificateManager.dispose().catch(() => undefined);
    throw err;
  }
  const sessions: ReadOnlySession[] = [];
  return Object.freeze({
    serverCertificate() {
      const c = client.serverCertificate;
      const der = Array.isArray(c) ? c[0] : c;
      return der ? Buffer.from(der) : undefined;
    },
    async openSession(username: string, password: string) {
      const session = await client.createSession({ type: UserTokenType.UserName, userName: username, password });
      const s = wrapSession(session, note);
      sessions.push(s);
      return s;
    },
    onLost(cb: (reason: string) => void) {
      lost.push(cb);
    },
    onNote(cb: (note: string) => void) {
      notes.push(cb);
    },
    async close() {
      if (closed) return;
      closed = true;
      for (const s of sessions) await s.close();
      await client.disconnect().catch(() => undefined);
      await clientCertificateManager.dispose().catch(() => undefined);
    },
  } satisfies ReadOnlyConnection);
}
