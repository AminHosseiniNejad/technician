/**
 * v0.17 alarm notifications: major alarms of a machine's alarm tree are sent by email or SMS to the machine's
 * recipients. Alarms that turn major within a short window go out as one message per recipient. The mail server and
 * the SMS provider are set on the server (.env), not in the app.
 *
 * GET    /api/machines/:machineId/alarm-notify               -> AlarmNotifyOverview
 * POST   /api/machines/:machineId/alarm-notify/recipients    body AlarmRecipientInput -> AlarmRecipient (admin)
 * PATCH  /api/alarm-recipients/:recipientId                  body Partial<AlarmRecipientInput> -> AlarmRecipient (admin)
 * DELETE /api/alarm-recipients/:recipientId                  -> 204 (admin)
 * POST   /api/alarm-recipients/:recipientId/test             -> AlarmNotification (admin; sends a test message now)
 */
export type AlarmNotifyChannel = 'email' | 'sms';

export interface AlarmRecipientInput {
  name: string;
  channel: AlarmNotifyChannel;
  /** Email address, or phone number in international form (+46701234567). */
  address: string;
  enabled?: boolean;
}

export interface AlarmRecipient extends Required<AlarmRecipientInput> {
  id: string;
  machineId: string;
  createdAt: string;
  createdByName: string;
}

export interface AlarmNotification {
  id: string;
  recipientId?: string;
  recipientName: string;
  channel: AlarmNotifyChannel;
  address: string;
  at: string;
  status: 'sent' | 'failed';
  /** Number of alarms in the message (0 for a test). */
  alarms: number;
  text: string;
  error?: string;
  test?: boolean;
}

export interface AlarmNotifyOverview {
  /** Which channels the server can send on (configured in .env). */
  channels: { email: boolean; sms: boolean; smsProvider?: string };
  recipients: AlarmRecipient[];
  /** Latest sent / failed messages, newest first (at most 100). */
  log: AlarmNotification[];
}
