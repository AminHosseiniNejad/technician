/**
 * PLC link for the polled protocols (v0.8): S7-1500 Web API and S7comm (PUT/GET).
 *
 * Same surface as the OPC UA PlcLink (state, certificate, missing nodes, nodes, item count), so the gateway and the API
 * treat all protocols alike. Values are read every samplingMs and only changes are reported (like an OPC UA
 * subscription with the same sampling interval). S7comm has no events. Web API (v0.9): when the CPU lists them in
 * Api.Browse, the diagnostic buffer and the alarm list are read every EVENT_POLL_MS and new entries become the same
 * PlcEvents as OPC UA events (diagnostic / alarm raised, acked, cleared). Entries present at connect are the baseline
 * and are not re-sent, so a reconnect does not duplicate history.
 *
 * Web API: the server certificate is fetched first (TLS handshake only) and the password is sent only after an admin
 * approved exactly that thumbprint. S7comm: no certificate, no login; the admin confirmed that when choosing it.
 * All PLC access goes through ./webapi/webApiReadOnly.ts and ./s7/s7ReadOnly.ts.
 */
import type { ConnectionState, GatewayInstructions, GatewayStatus, PlcEvent } from '@tagzon/api-contract';
import type { Link } from './link.js';
import type { NodeView } from './plc.js';
import { certInfo } from './plc.js';
import type { ReadResult } from './opcua/readOnlySession.js';
import { connectS7ReadOnly, parseS7Address, type S7Address, type S7Connection } from './s7/s7ReadOnly.js';
import { openWebApiSession, probeCertificate, type WebApiAlarm, type WebApiDiagEntry, type WebApiSession } from './webapi/webApiReadOnly.js';

export const EVENT_POLL_MS = 5000;
const DIAG_COUNT = 50;
const ALARM_COUNT = 200;
export type PolledEvent = Omit<PlcEvent, 'seq' | 'serverTime'>;

const EXPIRY_WARN_MS = 60 * 24 * 3600 * 1000;
const MISSING = /NodeIdUnknown|TypeMismatch/;

export const S7_WARNING = 'S7comm is unencrypted and has no login. "Permit access with PUT/GET" also lets other S7 clients write; LogiPulse only sends read requests.';
export const WEBAPI_WRITE_WARNING =
  'The Web API user for reading has the permission to write PLC values (write_value). LogiPulse only reads with it (approved writes use the separate write user), but a user with read rights only is safer.';

export interface PollLinkOptions {
  protocol: 'webapi' | 's7';
  password: string;
  onSample(nodeId: string, key: string, r: ReadResult): void;
  /** Web API diagnostic buffer / alarm list entries that appeared since connect. */
  onEvent?(e: PolledEvent): void;
  log?(msg: string): void;
  /** Tests only. */
  eventPollMs?: number;
}

/** Diagnostic entry -> event; the signature identifies an entry across polls (time + text ids + status). */
export function diagEvent(e: WebApiDiagEntry): { sig: string; ev: PolledEvent } {
  const sig = `${e.time ?? ''}|${e.event?.textlist_id ?? ''}|${e.event?.text_id ?? ''}|${e.status ?? ''}|${e.short_text ?? ''}`;
  const text = [e.short_text, e.status && e.status !== 'incoming' ? `(${e.status})` : ''].filter(Boolean).join(' ') || 'Diagnostic entry';
  return {
    sig,
    ev: {
      kind: 'diagnostic',
      id: e.event ? `diag:${e.event.textlist_id ?? 0}:${e.event.text_id ?? 0}` : 'diag',
      text,
      state: e.status === 'outgoing' ? 'cleared' : e.status === 'incoming' ? 'raised' : undefined,
      sourceTime: validTime(e.time),
    },
  };
}

/** Alarm list entry -> state ("raised" / "acked" / "cleared") used to diff two polls. */
export function alarmState(a: WebApiAlarm): 'raised' | 'acked' | 'cleared' {
  if (a.status === 'outgoing') return 'cleared';
  return a.acknowledgement?.state === 'acknowledged' ? 'acked' : 'raised';
}

function validTime(t?: string): string {
  const ms = t ? Date.parse(t) : NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : new Date().toISOString();
}

const alarmKey = (a: WebApiAlarm) => String(a.id ?? a.alarm_number ?? a.alarm_text ?? '');

interface Driver {
  read(ids: string[]): Promise<ReadResult[]>;
  close(): Promise<void>;
}

type CertInfo = NonNullable<GatewayStatus['serverCertificate']>;

export class PollLink implements Link {
  state: ConnectionState = 'disabled';
  error?: string;
  endpointUrl?: string;
  certificate?: CertInfo;
  certificateExpiresSoon = false;
  missingNodes = new Set<string>();
  writableNodes = new Set<string>();
  overload = false;
  warnings: string[] = [];
  readonly nodes = new Map<string, NodeView>();

  private desired?: GatewayInstructions;
  private stopped = false;
  private driver?: Driver;
  private connKey?: string;
  private certUrl?: string;
  private certAt = 0;
  private wanted = new Map<string, string>();
  private polled = 0;
  private last = new Map<string, string>();
  private pollTimer?: NodeJS.Timeout;
  private generation = 0;
  private nextAttempt = 0;
  private backoffMs = 0;
  private busy?: Promise<void>;
  private again = false;
  private session?: WebApiSession;
  private eventTimer?: NodeJS.Timeout;
  private diagSeen?: Set<string>;
  private alarmSeen?: Map<string, 'raised' | 'acked' | 'cleared'>;
  private eventMethods = { diag: false, alarms: false };

  constructor(private readonly opts: PollLinkOptions) {}

  get subscribedItems() {
    return this.polled;
  }

  setStopped(stopped: boolean) {
    this.stopped = stopped;
  }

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
    this.opts.log?.(`plc (${this.opts.protocol}): ${this.error}`);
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
    if (this.driver && this.connKey !== key) await this.teardown();
    this.endpointUrl = d.endpointUrl;

    if (!this.driver) {
      if (Date.now() < this.nextAttempt) return;
      this.state = 'connecting';
      if (this.opts.protocol === 'webapi') {
        if (!(await this.webApiApproved(d))) return;
        if (!d.username) throw new Error('No Web API user configured');
        const session = await openWebApiSession({ url: d.endpointUrl, thumbprint: this.certificate!.thumbprint, username: d.username, password: this.opts.password });
        const perms = await session.permissions().catch(() => [] as string[]);
        this.warnings = perms.includes('write_value') ? [WEBAPI_WRITE_WARNING] : [];
        this.driver = webApiDriver(session);
        const methods = await session.methods().catch(() => [] as string[]);
        this.eventMethods = { diag: methods.includes('DiagnosticBuffer.Browse'), alarms: methods.includes('Alarms.Browse') };
        this.session = session;
        this.diagSeen = undefined;
        this.alarmSeen = undefined;
        if (this.opts.onEvent && (this.eventMethods.diag || this.eventMethods.alarms)) this.scheduleEvents(0);
        else this.opts.log?.('plc (webapi): this CPU offers no diagnostic buffer / alarm methods; values only');
      } else {
        const u = new URL(d.endpointUrl);
        if (u.protocol !== 's7:') throw new Error('The S7 endpoint must look like s7://host?rack=0&slot=1');
        const conn = await connectS7ReadOnly({
          host: u.hostname,
          port: u.port ? Number(u.port) : 102,
          rack: Number(u.searchParams.get('rack') ?? 0),
          slot: Number(u.searchParams.get('slot') ?? 1),
        });
        const gen = this.generation;
        conn.onLost((reason) => {
          if (gen === this.generation) this.fail(new Error(`PLC ${reason}; reconnecting`));
        });
        this.warnings = [S7_WARNING];
        this.driver = s7Driver(conn);
      }
      this.connKey = key;
      this.missingNodes.clear();
      this.last.clear();
      this.overload = false;
    }
    this.syncNodes(d);
    this.state = 'connected';
    this.error = undefined;
    this.backoffMs = 0;
    if (!this.pollTimer) this.schedule(0);
  }

  /** Web API pinning: fetch the certificate (handshake only) and wait for the admin's approval of it. */
  private async webApiApproved(d: GatewayInstructions): Promise<boolean> {
    const stale = !this.certificate || this.certUrl !== d.endpointUrl || (!this.certificate.approved && Date.now() - this.certAt > 30_000);
    if (stale) {
      const der = await probeCertificate(d.endpointUrl);
      this.certificate = certInfo(der);
      this.certUrl = d.endpointUrl;
      this.certAt = Date.now();
      this.certificateExpiresSoon = Date.parse(this.certificate.notAfter) - Date.now() < EXPIRY_WARN_MS;
    }
    const approved = d.approvedThumbprint === this.certificate!.thumbprint;
    this.certificate!.approved = approved;
    if (!approved) {
      this.state = 'connecting';
      this.error = d.approvedThumbprint ? 'Server certificate does not match the approved thumbprint' : 'Server certificate awaiting approval by an admin';
    }
    return approved;
  }

  private syncNodes(d: GatewayInstructions) {
    this.wanted = new Map(d.nodes.map((n) => [n.nodeId, n.key]));
    for (const [id, key] of this.wanted) {
      const n = this.nodes.get(id);
      if (n) n.key = key;
      else this.nodes.set(id, { nodeId: id, key });
      if (this.opts.protocol === 's7' && !parseS7Address(id)) {
        this.missingNodes.add(id);
        this.nodes.get(id)!.quality = 'Bad_NodeIdInvalid';
      }
    }
    for (const id of [...this.nodes.keys()]) if (!this.wanted.has(id)) this.nodes.delete(id);
    for (const id of [...this.missingNodes]) if (!this.wanted.has(id)) this.missingNodes.delete(id);
    for (const id of [...this.last.keys()]) if (!this.wanted.has(id)) this.last.delete(id);
  }

  private scheduleEvents(ms: number) {
    const gen = this.generation;
    this.eventTimer = setTimeout(() => void this.pollEvents(gen), ms);
  }

  /** Diagnostic buffer and alarm list: the first read is the baseline, later reads report what is new or changed. */
  private async pollEvents(gen: number) {
    const s = this.session;
    if (gen !== this.generation || !s) return;
    try {
      if (this.eventMethods.diag) {
        const entries = await s.diagnosticBuffer(DIAG_COUNT);
        if (gen !== this.generation) return;
        const mapped = entries.map(diagEvent);
        if (!this.diagSeen) this.diagSeen = new Set(mapped.map((m) => m.sig));
        else {
          // the buffer is newest first: report oldest first
          for (const m of [...mapped].reverse()) {
            if (this.diagSeen.has(m.sig)) continue;
            this.diagSeen.add(m.sig);
            this.opts.onEvent?.(m.ev);
          }
          if (this.diagSeen.size > 5000) this.diagSeen = new Set(mapped.map((m) => m.sig));
        }
      }
      if (this.eventMethods.alarms) {
        const list = await s.alarms(ALARM_COUNT);
        if (gen !== this.generation) return;
        const now = new Map(list.map((a) => [alarmKey(a), a] as const));
        if (!this.alarmSeen) this.alarmSeen = new Map([...now].map(([k, a]) => [k, alarmState(a)]));
        else {
          for (const [k, a] of now) {
            const st = alarmState(a);
            if (this.alarmSeen.get(k) === st) continue;
            this.alarmSeen.set(k, st);
            this.opts.onEvent?.({
              kind: 'alarm',
              id: a.alarm_number !== undefined ? String(a.alarm_number) : k,
              text: a.alarm_text || a.info_text || `Alarm ${k}`,
              severity: a.priority,
              state: st,
              sourceTime: validTime(st === 'acked' ? a.acknowledgement?.timestamp ?? a.timestamp : a.timestamp),
            });
          }
          for (const [k, st] of [...this.alarmSeen]) {
            if (now.has(k)) continue;
            this.alarmSeen.delete(k);
            if (st !== 'cleared') this.opts.onEvent?.({ kind: 'alarm', id: k, text: `Alarm ${k} gone from the alarm list`, state: 'cleared', sourceTime: new Date().toISOString() });
          }
        }
      }
    } catch (err) {
      // an event read failing is not a reason to drop the value connection; try again next round
      this.opts.log?.(`plc (webapi): event read failed: ${(err as Error)?.message ?? err}`);
    }
    if (gen === this.generation) this.scheduleEvents(this.opts.eventPollMs ?? EVENT_POLL_MS);
  }

  private schedule(ms: number) {
    const gen = this.generation;
    this.pollTimer = setTimeout(() => void this.poll(gen), ms);
  }

  private async poll(gen: number) {
    if (gen !== this.generation || !this.driver) return;
    const samplingMs = Math.max(100, this.desired?.samplingMs || 1000);
    const started = Date.now();
    const ids = [...this.wanted.keys()].filter((id) => !this.missingNodes.has(id));
    this.polled = ids.length;
    try {
      if (ids.length) {
        const res = await this.driver.read(ids);
        if (gen !== this.generation) return;
        ids.forEach((id, i) => this.onResult(id, res[i] ?? { quality: 'Bad_NoCommunication', value: null }));
      }
    } catch (err) {
      if (gen === this.generation) this.fail(err);
      return;
    }
    const took = Date.now() - started;
    // the CPU cannot keep up with the sampling interval: report it like an OPC UA overload
    this.overload = took > samplingMs;
    if (gen === this.generation) this.schedule(Math.max(0, samplingMs - took));
  }

  private onResult(id: string, r: ReadResult) {
    const n = this.nodes.get(id);
    const key = this.wanted.get(id);
    if (!n || !key) return;
    if (MISSING.test(r.quality)) {
      this.missingNodes.add(id);
      n.quality = r.quality;
      return;
    }
    const sig = `${r.quality}|${JSON.stringify(r.value)}`;
    if (this.last.get(id) === sig) return;
    this.last.set(id, sig);
    n.value = r.value;
    n.quality = r.quality;
    this.opts.onSample(id, key, r);
  }

  async teardown() {
    this.generation++;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = undefined;
    if (this.eventTimer) clearTimeout(this.eventTimer);
    this.eventTimer = undefined;
    this.session = undefined;
    const drv = this.driver;
    this.driver = undefined;
    this.connKey = undefined;
    this.polled = 0;
    if (drv) await drv.close().catch(() => undefined);
  }

  async close() {
    this.stopped = true;
    if (this.busy) await this.busy.catch(() => undefined);
    await this.teardown();
  }
}

function webApiDriver(s: WebApiSession): Driver {
  return {
    read: async (ids) => (await s.read(ids)).map((r) => ({ quality: r.quality, value: r.value })),
    close: () => s.close(),
  };
}

function s7Driver(c: S7Connection): Driver {
  return {
    async read(ids) {
      const parsed = ids.map((id) => parseS7Address(id));
      const ok = parsed.filter((a): a is S7Address => !!a);
      const res = ok.length ? await c.read(ok) : [];
      let k = 0;
      return parsed.map((a) => (a ? { quality: res[k]!.quality, value: res[k++]!.value } : { quality: 'Bad_NodeIdInvalid', value: null }));
    },
    close: () => c.close(),
  };
}
