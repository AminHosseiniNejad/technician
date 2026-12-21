/**
 * v0.17 alarm notifications: major alarms by email or SMS, batched per machine, logged; recipients managed by admins.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AlarmNotification, AlarmNotifyOverview, AlarmRecipient, GatewayInstructions, GatewayStatus, LiveSample, NodeMapping, OnlineConfig } from '@tagzon/api-contract';
import { AlarmNotifier, composeMessage } from '../src/alarmNotify/notifier.js';
import { cleanAddress, createSenders, type Senders } from '../src/alarmNotify/senders.js';
import { setup, teardown, type Ctx } from './onlineHelpers.js';

const BIT = 'db:Plant_Data.Conveyor.Running';
const LEVEL = 'db:Plant_Data.Limits.Max_Level';

describe('alarm notification messages and senders', () => {
  const m = { name: 'Press 4', site: 'Plant A', line: 'Line 2' };
  const a = (path: string, status = 'STATE_ALARM') => ({ path, status, value: 1, at: '2026-12-20T13:03:12.000Z' });

  it('composes one email listing the alarms and a short SMS with the link', () => {
    const one = composeMessage('email', m, [a('Hydraulics / Oil pressure low')], 'https://t.example/machines/1/online?view=alarms');
    expect(one.subject).toBe('MAJOR alarm: Press 4 – Hydraulics / Oil pressure low');
    expect(one.text).toContain('A major alarm on Press 4 (Plant A / Line 2):');
    expect(one.text).toContain('Hydraulics / Oil pressure low  STATE_ALARM  value 1');
    expect(one.text).toContain('Open the alarms: https://t.example/machines/1/online?view=alarms');
    const three = composeMessage('email', m, [a('A'), a('B'), a('C')], 'L');
    expect(three.subject).toBe('3 MAJOR alarms: Press 4');
    const sms = composeMessage('sms', m, [a('Hydraulics / Oil pressure low'), a('B')], 'https://t.example/x');
    expect(sms.text).toMatch(/^MAJOR Press 4: Hydraulics \/ Oil pressure low STATE_ALARM \d\d:\d\d \(\+1 more\) https:\/\/t\.example\/x$/);
    const long = composeMessage('sms', m, [a('X'.repeat(500))], 'https://t.example/x');
    expect(long.text.length).toBeLessThanOrEqual(300);
    expect(long.text.endsWith(' https://t.example/x')).toBe(true);
  });

  it('checks addresses per channel', () => {
    expect(cleanAddress('email', ' tech@plant.example ')).toBe('tech@plant.example');
    expect(() => cleanAddress('email', 'not an address')).toThrow();
    expect(cleanAddress('sms', '+46 70-123 45 67')).toBe('+46701234567');
    expect(() => cleanAddress('sms', '0701234567')).toThrow(/international/);
  });

  it('sends SMS through 46elks, Twilio or a webhook', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    await createSenders({ smsProvider: '46elks', smsAccount: 'u', smsToken: 'p', smsFrom: 'Plant' }, fake).sms!('+46701234567', 'hello');
    await createSenders({ smsProvider: 'twilio', smsAccount: 'AC1', smsToken: 't', smsFrom: '+1555' }, fake).sms!('+46701234567', 'hello');
    await createSenders({ smsProvider: 'webhook', smsWebhookUrl: 'https://gw.example/sms', smsToken: 'k' }, fake).sms!('+46701234567', 'hello');
    expect(calls.map((c) => c.url)).toEqual(['https://api.46elks.com/a1/sms', 'https://api.twilio.com/2010-04-01/Accounts/AC1/Messages.json', 'https://gw.example/sms']);
    expect(String(calls[0]!.init.body)).toBe('from=Plant&to=%2B46701234567&message=hello');
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from('u:p').toString('base64')}`);
    expect(String(calls[1]!.init.body)).toBe('From=%2B1555&To=%2B46701234567&Body=hello');
    expect(JSON.parse(String(calls[2]!.init.body))).toEqual({ to: '+46701234567', text: 'hello', from: 'Tagzon' });
    expect((calls[2]!.init.headers as Record<string, string>).Authorization).toBe('Bearer k');
    // not configured: no sender
    expect(createSenders({ smsProvider: 'twilio', smsAccount: 'AC1' }).sms).toBeUndefined();
    expect(createSenders({}).email).toBeUndefined();
    const failing = (async () => new Response('bad number', { status: 400 })) as unknown as typeof fetch;
    await expect(createSenders({ smsProvider: 'webhook', smsWebhookUrl: 'https://gw.example/sms' }, failing).sms!('+46701234567', 'x')).rejects.toThrow(/400: bad number/);
  });
});

describe('alarm notifications (API)', () => {
  let c: Ctx;
  let cfg: OnlineConfig;
  let seq = 0;
  const sent: { channel: string; to: string; subject?: string; text: string }[] = [];
  const senders: Senders = {
    email: async (to, subject, text) => void sent.push({ channel: 'email', to, subject, text }),
    sms: async (to, text) => void sent.push({ channel: 'sms', to, text }),
    smsProvider: 'webhook',
  };
  const status = (): GatewayStatus => ({ state: 'connected', missingNodes: [], writableNodes: [], subscribedItems: 2, backlog: 0 }) as GatewayStatus;
  const sample = (key: string, value: LiveSample['value']): LiveSample => {
    const at = new Date().toISOString();
    return { seq: ++seq, key, value, quality: 'Good', sourceTime: at, serverTime: at };
  };
  const sync = async (samples: LiveSample[] = []): Promise<GatewayInstructions> => {
    const r = await c.app.inject({
      method: 'POST',
      url: '/api/gateway/sync',
      headers: { authorization: `Bearer ${cfg.gatewayToken}` },
      payload: { gatewayId: cfg.gatewayId, gatewayVersion: 'test', status: status(), fromSeq: samples[0]?.seq ?? seq + 1, samples, events: [] },
    });
    expect(r.statusCode, r.body).toBe(200);
    return r.json();
  };
  const req = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown, cookie = c.admin) =>
    c.app.inject({ method, url, headers: { cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) });
  const notifier = () => (c.app as unknown as { tagzonServices: { notifier: AlarmNotifier } }).tagzonServices.notifier;

  beforeAll(async () => {
    c = await setup('tech-alarmnotify-', { notifySenders: senders, notifyBatchMs: 60_000 });
    const put = await req('PUT', `/api/machines/${c.machineId}/online`, { enabled: true, endpointUrl: 'opc.tcp://127.0.0.1:4840' });
    expect(put.statusCode, put.body).toBe(200);
    cfg = put.json();
    const map = new Map((((await req('GET', `/api/machines/${c.machineId}/online/nodes`)).json()) as NodeMapping[]).map((m) => [m.key, m]));
    expect(map.has(BIT) && map.has(LEVEL)).toBe(true);
    const area = (await req('POST', `/api/machines/${c.machineId}/alarm-tree/nodes`, { kind: 'area', name: 'Conveyor' })).json() as { id: string };
    for (const p of [
      { name: 'Belt stopped', point: { key: BIT, condition: { kind: 'bool', alarmWhen: true, severity: 'MAJOR' }, latching: true } },
      { name: 'Level', point: { key: LEVEL, condition: { kind: 'limits', hi: 80, hihi: 95 }, latching: false } },
    ]) {
      const r = await req('POST', `/api/machines/${c.machineId}/alarm-tree/nodes`, { kind: 'point', parentId: area.id, ...p });
      expect(r.statusCode, r.body).toBe(201);
    }
  });
  afterAll(() => teardown(c));

  let email: AlarmRecipient;
  let sms: AlarmRecipient;

  it('admins add email and SMS recipients; addresses are checked; others may only look', async () => {
    const url = `/api/machines/${c.machineId}/alarm-notify/recipients`;
    expect((await req('POST', url, { name: 'On call', channel: 'sms', address: '+46701234567' }, c.tech)).statusCode).toBe(403);
    expect((await req('POST', url, { name: 'On call', channel: 'sms', address: '0701234567' })).statusCode).toBe(400);
    expect((await req('POST', url, { name: 'X', channel: 'fax', address: '1' })).statusCode).toBe(400);
    const e = await req('POST', url, { name: 'Maintenance', channel: 'email', address: 'maint@plant.example' });
    expect(e.statusCode, e.body).toBe(201);
    email = e.json();
    const s = await req('POST', url, { name: 'On call', channel: 'sms', address: '+46 70 123 45 67' });
    expect(s.statusCode, s.body).toBe(201);
    sms = s.json();
    expect(sms.address).toBe('+46701234567');
    expect((await req('POST', url, { name: 'Again', channel: 'sms', address: '+46701234567' })).statusCode).toBe(409);
    const o = (await req('GET', `/api/machines/${c.machineId}/alarm-notify`, undefined, c.tech)).json() as AlarmNotifyOverview;
    expect(o.channels).toEqual({ email: true, sms: true, smsProvider: 'webhook' });
    expect(o.recipients.map((r) => r.name)).toEqual(['Maintenance', 'On call']);
  });

  it('sends major alarms (not minor ones) as one message per recipient, and logs them', async () => {
    await sync();
    await sync([sample(BIT, true), sample(LEVEL, 85)]); // MAJOR (bit) + MINOR (level HI)
    const out = await notifier().flush(c.machineId);
    expect(out.map((n) => [n.channel, n.status, n.alarms])).toEqual([
      ['email', 'sent', 1],
      ['sms', 'sent', 1],
    ]);
    expect(sent.find((x) => x.channel === 'email')).toMatchObject({ to: 'maint@plant.example', subject: expect.stringContaining('Conveyor / Belt stopped') });
    expect(sent.find((x) => x.channel === 'sms')!.text).toContain(`/machines/${c.machineId}/online?view=alarms&sub=active`);
    // the minor alarm escalating to major is a new major alarm
    sent.length = 0;
    await sync([sample(LEVEL, 97)]);
    const esc = await notifier().flush(c.machineId);
    expect(esc).toHaveLength(2);
    expect(sent[0]!.text).toContain('Conveyor / Level');
    // nothing new: nothing sent
    expect(await notifier().flush(c.machineId)).toEqual([]);
    const o = (await req('GET', `/api/machines/${c.machineId}/alarm-notify`)).json() as AlarmNotifyOverview;
    expect(o.log).toHaveLength(4);
  });

  it('switched-off recipients get nothing; a test message is sent at once', async () => {
    const off = await req('PATCH', `/api/alarm-recipients/${sms.id}`, { enabled: false });
    expect(off.statusCode, off.body).toBe(200);
    expect((await req('PATCH', `/api/alarm-recipients/${sms.id}`, { channel: 'email' })).statusCode).toBe(400);
    sent.length = 0;
    notifier().onLogs(c.machineId, [{ nodeId: null, path: 'Conveyor / Manual', kind: 'alarm', at: new Date().toISOString(), severity: 'MAJOR' }]);
    const out = await notifier().flush(c.machineId);
    expect(out.map((n) => n.channel)).toEqual(['email']);
    const t = await req('POST', `/api/alarm-recipients/${email.id}/test`);
    expect(t.statusCode, t.body).toBe(200);
    expect(t.json() as AlarmNotification).toMatchObject({ status: 'sent', test: true, alarms: 0 });
    expect((await req('POST', `/api/alarm-recipients/${email.id}/test`, undefined, c.tech)).statusCode).toBe(403);
    expect((await req('DELETE', `/api/alarm-recipients/${sms.id}`)).statusCode).toBe(204);
    const actions = (await c.db.query<{ action: string }>("SELECT action FROM audit_events WHERE action LIKE 'alarm.recipient.%' ORDER BY seq")).rows.map((r) => r.action);
    expect(actions).toEqual(['alarm.recipient.add', 'alarm.recipient.add', 'alarm.recipient.update', 'alarm.recipient.remove']);
  });

  it('logs failed sends after retrying, and says when a channel is not set up', async () => {
    let tries = 0;
    const n = new AlarmNotifier(c.db, { email: async () => void (tries++, (() => { throw new Error('mail server down'); })()) }, { publicBaseUrl: 'http://x', retryMs: [1, 1] });
    const failed = await n.test(email, 'Pump');
    expect(tries).toBe(3);
    expect(failed).toMatchObject({ status: 'failed', error: 'mail server down' });
    const none = new AlarmNotifier(c.db, {}, { publicBaseUrl: 'http://x' });
    expect(await none.test(email, 'Pump')).toMatchObject({ status: 'failed', error: expect.stringContaining('TAGZON_SMTP_URL') });
  });
});
