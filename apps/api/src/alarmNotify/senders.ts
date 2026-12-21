import nodemailer from 'nodemailer';

/**
 * v0.17 how alarm notifications leave the server. Set in .env (secrets never in the database):
 *
 * Email (SMTP):
 *   TAGZON_SMTP_URL    smtp://user:password@mail.plant.local:587  (STARTTLS when offered) or smtps://...:465
 *   TAGZON_SMTP_FROM   "Tagzon <technician@plant.local>"
 *
 * SMS: TAGZON_SMS_PROVIDER = 46elks | twilio | webhook
 *   46elks:  TAGZON_SMS_ACCOUNT (API username), TAGZON_SMS_TOKEN (API password), TAGZON_SMS_FROM (sender
 *            name, 3..11 letters, or a number)
 *   twilio:  TAGZON_SMS_ACCOUNT (Account SID), TAGZON_SMS_TOKEN (Auth token), TAGZON_SMS_FROM (number)
 *   webhook: TAGZON_SMS_WEBHOOK_URL (POST JSON { to, text, from }), TAGZON_SMS_TOKEN (optional, sent as
 *            "Authorization: Bearer ..."), for an SMS gateway on the plant network or any other provider.
 */
export interface NotifyConfig {
  smtpUrl?: string;
  smtpFrom?: string;
  smsProvider?: '46elks' | 'twilio' | 'webhook';
  smsAccount?: string;
  smsToken?: string;
  smsFrom?: string;
  smsWebhookUrl?: string;
}

export function notifyConfigFromEnv(env: NodeJS.ProcessEnv = process.env): NotifyConfig {
  const p = (env.TAGZON_SMS_PROVIDER ?? '').trim().toLowerCase();
  return {
    smtpUrl: env.TAGZON_SMTP_URL || undefined,
    smtpFrom: env.TAGZON_SMTP_FROM || undefined,
    smsProvider: p === '46elks' || p === 'twilio' || p === 'webhook' ? p : undefined,
    smsAccount: env.TAGZON_SMS_ACCOUNT || undefined,
    smsToken: env.TAGZON_SMS_TOKEN || undefined,
    smsFrom: env.TAGZON_SMS_FROM || undefined,
    smsWebhookUrl: env.TAGZON_SMS_WEBHOOK_URL || undefined,
  };
}

export interface Senders {
  email?: (to: string, subject: string, text: string) => Promise<void>;
  sms?: (to: string, text: string) => Promise<void>;
  smsProvider?: string;
}

const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;
const PHONE = /^\+[1-9]\d{6,14}$/;

/** Checks an address for its channel; returns it cleaned (phone: spaces and dashes removed), or throws. */
export function cleanAddress(channel: 'email' | 'sms', raw: string): string {
  const a = raw.trim();
  if (channel === 'email') {
    if (a.length > 254 || !EMAIL.test(a)) throw new Error('Not an email address');
    return a;
  }
  const p = a.replace(/[\s\-().]/g, '');
  if (!PHONE.test(p)) throw new Error('Give the phone number in international form, e.g. +46701234567');
  return p;
}

async function check(res: Response, what: string): Promise<void> {
  if (res.ok) return;
  const body = (await res.text().catch(() => '')).slice(0, 300);
  throw new Error(`${what} answered ${res.status}${body ? `: ${body}` : ''}`);
}

export function createSenders(c: NotifyConfig, fetchImpl: typeof fetch = fetch): Senders {
  const out: Senders = {};
  if (c.smtpUrl) {
    const transport = nodemailer.createTransport(c.smtpUrl);
    const from = c.smtpFrom ?? 'Tagzon <technician@localhost>';
    out.email = async (to, subject, text) => {
      await transport.sendMail({ from, to, subject, text });
    };
  }
  const basic = (u: string, p: string) => `Basic ${Buffer.from(`${u}:${p}`).toString('base64')}`;
  if (c.smsProvider === '46elks' && c.smsAccount && c.smsToken) {
    out.smsProvider = '46elks';
    out.sms = async (to, text) => {
      const res = await fetchImpl('https://api.46elks.com/a1/sms', {
        method: 'POST',
        headers: { Authorization: basic(c.smsAccount!, c.smsToken!), 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ from: c.smsFrom ?? 'Tagzon', to, message: text }).toString(),
        signal: AbortSignal.timeout(15_000),
      });
      await check(res, '46elks');
    };
  } else if (c.smsProvider === 'twilio' && c.smsAccount && c.smsToken && c.smsFrom) {
    out.smsProvider = 'twilio';
    out.sms = async (to, text) => {
      const res = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(c.smsAccount!)}/Messages.json`, {
        method: 'POST',
        headers: { Authorization: basic(c.smsAccount!, c.smsToken!), 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ From: c.smsFrom!, To: to, Body: text }).toString(),
        signal: AbortSignal.timeout(15_000),
      });
      await check(res, 'Twilio');
    };
  } else if (c.smsProvider === 'webhook' && c.smsWebhookUrl) {
    out.smsProvider = 'webhook';
    out.sms = async (to, text) => {
      const res = await fetchImpl(c.smsWebhookUrl!, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(c.smsToken ? { Authorization: `Bearer ${c.smsToken}` } : {}) },
        body: JSON.stringify({ to, text, from: c.smsFrom ?? 'Tagzon' }),
        signal: AbortSignal.timeout(15_000),
      });
      await check(res, 'The SMS gateway');
    };
  }
  return out;
}
