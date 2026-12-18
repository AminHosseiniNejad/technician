/**
 * One PLC link: one secure channel, one session, one subscription per CPU.
 *
 * Certificate pinning: the secure channel (SignAndEncrypt, Basic256Sha256) is opened first and the
 * server certificate recorded in the status. The user session (password) is only created, and values
 * only read, once GatewayInstructions.approvedThumbprint equals that thumbprint.
 *
 * All OPC UA access goes through ./opcua/readOnlySession.ts.
 */
import { X509Certificate, createHash } from 'node:crypto';
import type { GatewayInstructions, GatewayStatus, ConnectionState } from '@technician/api-contract';
import type { Link } from './link.js';
import { connectReadOnly, type EventFields, type ReadOnlyConnection, type ReadOnlySession, type ReadOnlySubscription, type ReadResult } from './opcua/readOnlySession.js';

const CURRENT_WRITE = 0x02;
const EXPIRY_WARN_MS = 60 * 24 * 3600 * 1000;

/** Standard OPC UA server diagnostics and capabilities read once per session for the log (absent ones are skipped). */
const SERVER_INFO: [string, string][] = [
  ['i=2277', 'current sessions'],
  ['i=24095', 'max sessions'],
  ['i=2285', 'current subscriptions'],
  ['i=24096', 'max subscriptions'],
  ['i=24097', 'max monitored items'],
  ['i=2281', 'sessions timed out'],
  ['i=2282', 'sessions aborted'],
  ['i=3705', 'sessions rejected'],
];
const secs = (from?: number) => (from ? `${Math.round((Date.now() - from) / 1000)} s` : '-');

export interface PlcLinkOptions {
  pkiDir: string;
  password: string;
  onSample(nodeId: string, key: string, r: ReadResult): void;
  onEvent(e: EventFields): void;
  log?(msg: string): void;
}

export interface NodeView {
  nodeId: string;
  key: string;
  value?: unknown;
  quality?: string;
  sourceTime?: string;
}

type CertInfo = NonNullable<GatewayStatus['serverCertificate']>;

export class PlcLink implements Link {
  state: ConnectionState = 'disabled';
  error?: string;
  endpointUrl?: string;
  certificate?: CertInfo;
  certificateExpiresSoon = false;
  missingNodes = new Set<string>();
  writableNodes = new Set<string>();
  overload = false;
  readonly nodes = new Map<string, NodeView>();

  private desired?: GatewayInstructions;
  private stopped = false;
  private conn?: ReadOnlyConnection;
  private connKey?: string;
  private session?: ReadOnlySession;
  private sub?: ReadOnlySubscription;
  private subSampling = 0;
  private checked = new Set<string>();
  private monitored = new Set<string>();
  private budget = Infinity;
  private nextAttempt = 0;
  private backoffMs = 0;
  private busy?: Promise<void>;
  private again = false;
  // for the connection log
  private connectedAt?: number;
  private sessionAt?: number;
  private lastDataAt?: number;
  private loggedItems = -1;

  constructor(private readonly opts: PlcLinkOptions) {}

  get subscribedItems() {
    return this.monitored.size;
  }

  /** Local stop switch: disconnect and stay disconnected while set. */
  setStopped(stopped: boolean) {
    this.stopped = stopped;
  }

  /** Bring the link in line with the latest instructions (serialised; cheap when nothing changed). */
  reconcile(desired?: GatewayInstructions): Promise<void> {
    if (desired) this.desired = desired;
    if (this.busy) {
      this.again = true;
      return this.busy;
    }
    this.busy = (async () => {
      do {
        this.again = false;
        try {
          await this.step();
        } catch (err) {
          this.fail(err);
        }
      } while (this.again);
    })().finally(() => {
      this.busy = undefined;
    });
    return this.busy;
  }

  private fail(err: unknown) {
    this.error = (err as Error)?.message ?? String(err);
    this.state = 'error';
    this.opts.log?.(`plc: ${this.error}`);
    this.backoffMs = Math.min(30_000, this.backoffMs ? this.backoffMs * 2 : 1000);
    this.nextAttempt = Date.now() + this.backoffMs;
    void this.teardown();
  }

  private async step() {
    const d = this.desired;
    if (this.stopped || !d || !d.enabled) {
      await this.teardown();
      this.state = this.stopped ? 'stopped-locally' : 'disabled';
      this.error = undefined;
      return;
    }
    const key = `${d.endpointUrl}|${d.username ?? ''}`;
    if (this.conn && this.connKey !== key) await this.teardown();
    this.endpointUrl = d.endpointUrl;

    if (!this.conn) {
      if (Date.now() < this.nextAttempt) return;
      this.state = 'connecting';
      const conn = await connectReadOnly({ endpointUrl: d.endpointUrl, pkiDir: this.opts.pkiDir });
      this.conn = conn;
      this.connKey = key;
      this.connectedAt = Date.now();
      this.sessionAt = undefined;
      this.lastDataAt = undefined;
      this.opts.log?.(`plc: secure channel open to ${d.endpointUrl}`);
      conn.onNote((n) => {
        if (this.conn === conn) this.opts.log?.(`plc: ${n}`);
      });
      conn.onLost((reason) => {
        if (this.conn !== conn) return;
        this.opts.log?.(
          `plc: ${reason} after ${secs(this.connectedAt)} (session open for ${secs(this.sessionAt)}, last value ${this.lastDataAt ? `${secs(this.lastDataAt)} ago` : 'never'}, ${this.monitored.size} items)`,
        );
        this.fail(new Error(`PLC ${reason}; reconnecting`));
      });
      const der = conn.serverCertificate();
      if (!der) throw new Error('Server sent no certificate');
      this.certificate = certInfo(der);
      this.certificateExpiresSoon = Date.parse(this.certificate.notAfter) - Date.now() < EXPIRY_WARN_MS;
    }
    // ---- pinning: nothing is read before the admin approved exactly this certificate
    const approved = !!this.certificate && d.approvedThumbprint === this.certificate.thumbprint;
    if (this.certificate) this.certificate.approved = approved;
    if (!approved) {
      if (this.session) await this.teardown();
      this.state = 'connecting';
      this.error = d.approvedThumbprint
        ? 'Server certificate does not match the approved thumbprint'
        : 'Server certificate awaiting approval by an admin';
      return;
    }
    if (!this.session) {
      if (!d.username) throw new Error('No OPC UA user configured');
      this.session = await this.conn!.openSession(d.username, this.opts.password);
      this.sessionAt = Date.now();
      this.loggedItems = -1;
      await this.logServerInfo(this.session);
      this.checked.clear();
      this.missingNodes.clear();
      this.writableNodes.clear();
      this.budget = Infinity;
      this.overload = false;
    }
    const samplingMs = Math.max(100, d.samplingMs || 1000);
    if (!this.sub || this.subSampling !== samplingMs) {
      if (this.sub) await this.sub.terminate();
      this.monitored.clear();
      this.sub = await this.session.createSubscription(samplingMs);
      this.subSampling = samplingMs;
      const g = this.sub.granted;
      this.opts.log?.(
        `plc: subscription granted: publishing ${g.publishingIntervalMs} ms, keepalive every ${g.maxKeepAliveCount} publishes, lifetime ${g.lifetimeCount} publishes (${Math.round((g.publishingIntervalMs * g.lifetimeCount) / 1000)} s)`,
      );
      const q = await this.sub.monitorEvents((e) => this.opts.onEvent(e));
      if (q !== 'Good') this.opts.log?.(`plc: event monitoring not available (${q})`);
    }
    await this.syncNodes(d, samplingMs);
    if (this.monitored.size !== this.loggedItems) {
      this.loggedItems = this.monitored.size;
      this.opts.log?.(`plc: monitoring ${this.monitored.size} items (${this.missingNodes.size} not found)`);
    }
    this.state = 'connected';
    this.error = undefined;
    this.backoffMs = 0;
  }

  private async syncNodes(d: GatewayInstructions, samplingMs: number) {
    const wanted = new Map(d.nodes.map((n) => [n.nodeId, n.key]));
    // removed nodes
    const removed = [...this.monitored].filter((id) => !wanted.has(id));
    if (removed.length) {
      await this.sub!.unmonitor(removed);
      for (const id of removed) {
        this.monitored.delete(id);
        this.nodes.delete(id);
      }
    }
    for (const [id, key] of wanted) {
      const n = this.nodes.get(id);
      if (n) n.key = key;
      else this.nodes.set(id, { nodeId: id, key });
    }
    for (const id of [...this.nodes.keys()]) if (!wanted.has(id)) this.nodes.delete(id);

    // existence + access-level check, once per node and session
    const unchecked = [...wanted.keys()].filter((id) => !this.checked.has(id));
    if (unchecked.length) {
      const res = await this.session!.read(unchecked.flatMap((nodeId) => [
        { nodeId, attribute: 'NodeClass' as const },
        { nodeId, attribute: 'UserAccessLevel' as const },
      ]));
      unchecked.forEach((id, i) => {
        this.checked.add(id);
        const cls = res[2 * i];
        const acc = res[2 * i + 1];
        if (!cls.quality.startsWith('Good')) {
          this.missingNodes.add(id);
          const n = this.nodes.get(id);
          if (n) n.quality = cls.quality;
          return;
        }
        this.missingNodes.delete(id);
        if (acc.quality.startsWith('Good') && typeof acc.value === 'number' && (acc.value & CURRENT_WRITE)) {
          this.writableNodes.add(id);
          this.opts.log?.(`plc: warning: ${id} is writable for our user (we never write)`);
        } else this.writableNodes.delete(id);
      });
    }
    for (const id of [...this.missingNodes]) if (!wanted.has(id)) this.missingNodes.delete(id);
    for (const id of [...this.writableNodes]) if (!wanted.has(id)) this.writableNodes.delete(id);

    // add monitored items within the item budget
    const room = this.budget - this.monitored.size;
    const toAdd = [...wanted.keys()].filter((id) => !this.monitored.has(id) && !this.missingNodes.has(id)).slice(0, Math.max(0, room));
    if (!toAdd.length) return;
    // The server sends each new item's current value as its first notification, and that can arrive before
    // monitor() resolves. Accept notifications for items still being created: a constant value (a limit, a
    // setpoint) gets no second notification, so dropping the first would leave it without a value for good.
    const adding = new Set(toAdd);
    const results = await this.sub!.monitor(toAdd, samplingMs, (nodeId, r) => {
      if (!this.monitored.has(nodeId) && !adding.has(nodeId)) return;
      const n = this.nodes.get(nodeId);
      if (!n) return;
      if (/Overload/.test(r.quality)) this.overload = true;
      n.value = r.value;
      n.quality = r.quality;
      n.sourceTime = r.sourceTime?.toISOString();
      this.lastDataAt = Date.now();
      this.opts.onSample(nodeId, n.key, r);
    });
    adding.clear();
    let tooMany = false;
    for (const r of results) {
      if (r.quality === 'Good') this.monitored.add(r.nodeId);
      else if (/TooManyMonitoredItems/.test(r.quality)) tooMany = true;
      else if (/NodeIdUnknown|NodeIdInvalid|AttributeIdInvalid/.test(r.quality)) this.missingNodes.add(r.nodeId);
      else this.opts.log?.(`plc: cannot monitor ${r.nodeId}: ${r.quality}`);
    }
    if (tooMany) {
      // the CPU's item budget is exhausted: keep what we have, monitor fewer items from now on
      this.overload = true;
      this.budget = this.monitored.size;
      const failed = results.filter((r) => /TooManyMonitoredItems/.test(r.quality)).map((r) => r.nodeId);
      this.opts.log?.(`plc: Bad_TooManyMonitoredItems; item count reduced to ${this.budget} (${failed.length} not subscribed)`);
    }
  }

  /** One log line with the session timeout and the server's session/subscription counters (when it serves them). */
  private async logServerInfo(session: ReadOnlySession) {
    const parts = [`session timeout ${session.sessionTimeoutMs} ms`];
    try {
      const res = await session.read(SERVER_INFO.map(([nodeId]) => ({ nodeId, attribute: 'Value' as const })));
      res.forEach((r, i) => {
        if (r.quality.startsWith('Good') && r.value != null) parts.push(`${SERVER_INFO[i]![1]} ${String(r.value)}`);
      });
    } catch (err) {
      parts.push(`server counters not readable (${(err as Error).message})`);
    }
    this.opts.log?.(`plc: session open: ${parts.join(', ')}`);
  }

  async teardown() {
    const conn = this.conn;
    this.conn = undefined;
    this.connKey = undefined;
    const sub = this.sub;
    this.sub = undefined;
    this.session = undefined;
    this.monitored.clear();
    this.checked.clear();
    if (sub) await sub.terminate().catch(() => undefined);
    if (conn) await conn.close().catch(() => undefined);
  }

  async close() {
    this.stopped = true;
    if (this.busy) await this.busy.catch(() => undefined);
    await this.teardown();
  }
}

export function certInfo(der: Buffer): CertInfo {
  const thumbprint = createHash('sha1').update(der).digest('hex');
  try {
    const x = new X509Certificate(der);
    return { thumbprint, subject: x.subject.replace(/\n/g, ', '), notAfter: new Date(x.validTo).toISOString(), approved: false };
  } catch {
    return { thumbprint, subject: '(unreadable certificate)', notAfter: new Date(0).toISOString(), approved: false };
  }
}
