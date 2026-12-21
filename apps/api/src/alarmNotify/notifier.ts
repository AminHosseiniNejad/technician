import { randomUUID } from 'node:crypto';
import type { AlarmNotification, AlarmNotifyChannel, AlarmRecipient } from '@tagzon/api-contract';
import type { Db } from '../db.js';
import type { LogRow } from '../alarmTree/server.js';
import type { Senders } from './senders.js';

/**
 * v0.17 alarm notifications. Every alarm that turns MAJOR (a new alarm, or a minor one escalating) is collected per
 * machine for batchMs; then each enabled recipient of the machine gets one message listing them (an alarm flood is
 * one message, not dozens). Failed sends are retried twice; every message, sent or failed, is logged.
 */
export interface PendingAlarm {
  path: string;
  status?: string;
  value?: unknown;
  at: string;
}

const SMS_MAX = 300;
const EMAIL_LIST_MAX = 50;
const RETRY_MS = [2_000, 10_000];

const when = (at: string) => new Date(at).toLocaleString('sv-SE');
const fmtValue = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'number' ? String(Math.round(v * 1000) / 1000) : String(v));

/** The message for a batch of alarms (pure, for tests). */
export function composeMessage(
  channel: AlarmNotifyChannel,
  machine: { name: string; site?: string | null; line?: string | null },
  alarms: PendingAlarm[],
  link: string,
): { subject: string; text: string } {
  const n = alarms.length;
  const where = [machine.site, machine.line].filter(Boolean).join(' / ');
  const first = alarms[0]!;
  const subject = n === 1 ? `MAJOR alarm: ${machine.name} – ${first.path}` : `${n} MAJOR alarms: ${machine.name}`;
  if (channel === 'sms') {
    const head = `MAJOR ${machine.name}: ${first.path}${first.status ? ` ${first.status}` : ''} ${when(first.at).slice(11, 16)}`;
    const more = n > 1 ? ` (+${n - 1} more)` : '';
    const room = SMS_MAX - more.length - link.length - 1;
    return { subject, text: `${head.length > room ? `${head.slice(0, room - 1)}…` : head}${more} ${link}` };
  }
  const lines = alarms.slice(0, EMAIL_LIST_MAX).map((a) => `- ${when(a.at)}  ${a.path}${a.status ? `  ${a.status}` : ''}${a.value !== undefined && a.value !== null ? `  value ${fmtValue(a.value)}` : ''}`);
  if (n > EMAIL_LIST_MAX) lines.push(`… and ${n - EMAIL_LIST_MAX} more`);
  const text = [
    `${n === 1 ? 'A major alarm' : `${n} major alarms`} on ${machine.name}${where ? ` (${where})` : ''}:`,
    '',
    ...lines,
    '',
    `Open the alarms: ${link}`,
    '',
    'Sent by Tagzon. Acknowledge the alarms in Tagzon; replies to this message are not read.',
  ].join('\n');
  return { subject, text };
}

export class AlarmNotifier {
  private pending = new Map<string, PendingAlarm[]>();
  private timers = new Map<string, NodeJS.Timeout>();
  private running = new Set<Promise<unknown>>();

  constructor(
    private readonly db: Db,
    readonly senders: Senders,
    private readonly opts: { publicBaseUrl: string; batchMs?: number; retryMs?: number[] },
  ) {}

  get channels() {
    return { email: !!this.senders.email, sms: !!this.senders.sms, ...(this.senders.smsProvider ? { smsProvider: this.senders.smsProvider } : {}) };
  }

  /** From the alarm server: keeps the alarms that turned MAJOR and schedules the batch. */
  onLogs(machineId: string, logs: LogRow[]): void {
    const major = logs.filter((l) => l.kind === 'alarm' && l.severity === 'MAJOR');
    if (!major.length) return;
    const list = this.pending.get(machineId) ?? [];
    for (const l of major) list.push({ path: l.path, status: l.status, value: l.value, at: l.at });
    this.pending.set(machineId, list);
    if (!this.timers.has(machineId)) {
      const t = setTimeout(() => this.track(this.flush(machineId)), this.opts.batchMs ?? 15_000);
      t.unref?.();
      this.timers.set(machineId, t);
    }
  }

  /** Send the collected alarms of a machine now. */
  async flush(machineId: string): Promise<AlarmNotification[]> {
    const t = this.timers.get(machineId);
    if (t) clearTimeout(t);
    this.timers.delete(machineId);
    const alarms = this.pending.get(machineId) ?? [];
    this.pending.delete(machineId);
    if (!alarms.length) return [];
    const { rows: m } = await this.db.query<{ name: string; site: string | null; line: string | null; retired_at: unknown }>(
      'SELECT name, site, line, retired_at FROM machines WHERE id = $1',
      [machineId],
    );
    if (!m[0] || m[0].retired_at) return [];
    const recipients = (await this.recipients(machineId)).filter((r) => r.enabled);
    const link = `${this.opts.publicBaseUrl}/machines/${machineId}/online?view=alarms&sub=active`;
    const out: AlarmNotification[] = [];
    for (const r of recipients) {
      const msg = composeMessage(r.channel, m[0], alarms, link);
      out.push(await this.deliver(machineId, r, msg, alarms.length, false));
    }
    return out;
  }

  /** A test message to one recipient, now. */
  async test(r: AlarmRecipient, machineName: string): Promise<AlarmNotification> {
    const text =
      r.channel === 'sms'
        ? `Tagzon test: ${machineName} major alarms will be sent to this number.`
        : `This is a test from Tagzon.\n\nMajor alarms of ${machineName} will be sent to this address.\n\n${this.opts.publicBaseUrl}/machines/${r.machineId}/online?view=alarms&sub=notify`;
    return this.deliver(r.machineId, r, { subject: `Tagzon test: ${machineName}`, text }, 0, true);
  }

  async recipients(machineId: string): Promise<AlarmRecipient[]> {
    const { rows } = await this.db.query<Record<string, unknown>>('SELECT * FROM alarm_recipients WHERE machine_id = $1 ORDER BY lower(name), channel', [machineId]);
    return rows.map(toRecipient);
  }

  /** Wait for batches already being sent (tests, shutdown). */
  async idle(): Promise<void> {
    while (this.running.size) await Promise.allSettled([...this.running]);
  }

  stop(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    this.pending.clear();
  }

  private track(p: Promise<unknown>): void {
    const q = p.catch(() => undefined).finally(() => this.running.delete(q));
    this.running.add(q);
  }

  private async deliver(machineId: string, r: AlarmRecipient, msg: { subject: string; text: string }, alarms: number, test: boolean): Promise<AlarmNotification> {
    const send = r.channel === 'email' ? this.senders.email : this.senders.sms;
    let error: string | undefined;
    if (!send) error = r.channel === 'email' ? 'Email is not set up on the server (TAGZON_SMTP_URL)' : 'SMS is not set up on the server (TAGZON_SMS_PROVIDER)';
    else {
      const waits = this.opts.retryMs ?? RETRY_MS;
      for (let attempt = 0; ; attempt++) {
        try {
          if (r.channel === 'email') await this.senders.email!(r.address, msg.subject, msg.text);
          else await this.senders.sms!(r.address, msg.text);
          error = undefined;
          break;
        } catch (e) {
          error = (e as Error).message || String(e);
          if (attempt >= waits.length) break;
          await new Promise((res) => setTimeout(res, waits[attempt]));
        }
      }
    }
    const n: AlarmNotification = {
      id: randomUUID(),
      recipientId: r.id,
      recipientName: r.name,
      channel: r.channel,
      address: r.address,
      at: new Date().toISOString(),
      status: error ? 'failed' : 'sent',
      alarms,
      text: r.channel === 'email' ? `${msg.subject}\n\n${msg.text}` : msg.text,
      ...(error ? { error: error.slice(0, 500) } : {}),
      ...(test ? { test: true } : {}),
    };
    await this.db.query(
      `INSERT INTO alarm_notifications (id, machine_id, recipient_id, recipient_name, channel, address, at, status, alarms, text, error, test)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [n.id, machineId, r.id, r.name, r.channel, r.address, n.at, n.status, alarms, n.text, n.error ?? null, test],
    );
    return n;
  }
}

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : new Date(String(d)).toISOString());

export function toRecipient(r: Record<string, unknown>): AlarmRecipient {
  return {
    id: String(r.id),
    machineId: String(r.machine_id),
    name: String(r.name),
    channel: r.channel as AlarmNotifyChannel,
    address: String(r.address),
    enabled: !!r.enabled,
    createdAt: iso(r.created_at),
    createdByName: String(r.created_by_name),
  };
}

export function toNotification(r: Record<string, unknown>): AlarmNotification {
  return {
    id: String(r.id),
    ...(r.recipient_id ? { recipientId: String(r.recipient_id) } : {}),
    recipientName: String(r.recipient_name),
    channel: r.channel as AlarmNotifyChannel,
    address: String(r.address),
    at: iso(r.at),
    status: r.status as 'sent' | 'failed',
    alarms: Number(r.alarms),
    text: String(r.text),
    ...(r.error ? { error: String(r.error) } : {}),
    ...(r.test ? { test: true } : {}),
  };
}
