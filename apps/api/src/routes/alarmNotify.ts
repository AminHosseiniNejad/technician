import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import type { AlarmNotifyOverview, AlarmRecipient, AlarmRecipientInput } from '@tagzon/api-contract';
import { requireAdmin, requireUser } from '../auth.js';
import { audit } from '../audit.js';
import { badRequest, HttpError, notFound } from '../errors.js';
import { getMachine, isUuid } from '../repo.js';
import { cleanAddress } from '../alarmNotify/senders.js';
import { toNotification, toRecipient } from '../alarmNotify/notifier.js';
import type { AppDeps } from '../app.js';

/** v0.17 alarm notification recipients and log; see alarmNotify.ts in the contract. */
export const alarmNotifyRoutes =
  ({ db, notifier }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    const recipient = async (id: string): Promise<AlarmRecipient> => {
      if (!isUuid(id)) throw notFound('Recipient');
      const { rows } = await db.query<Record<string, unknown>>('SELECT * FROM alarm_recipients WHERE id = $1', [id]);
      if (!rows[0]) throw notFound('Recipient');
      return toRecipient(rows[0]);
    };
    const clean = (b: Partial<AlarmRecipientInput> | undefined, channel: AlarmRecipientInput['channel']) => {
      const name = typeof b?.name === 'string' ? b.name.trim() : '';
      if (!name || name.length > 100) throw badRequest('Give a name (100 characters at most)');
      let address: string;
      try {
        address = cleanAddress(channel, typeof b?.address === 'string' ? b.address : '');
      } catch (e) {
        throw badRequest((e as Error).message);
      }
      return { name, address };
    };
    const unique = (e: unknown) => {
      if (/unique|duplicate/i.test(String((e as Error)?.message))) throw new HttpError(409, 'conflict', 'That address is already a recipient for this machine');
      throw e;
    };

    app.get<{ Params: { machineId: string } }>('/api/machines/:machineId/alarm-notify', async (req): Promise<AlarmNotifyOverview> => {
      requireUser(req);
      const m = await getMachine(db, req.params.machineId);
      const { rows } = await db.query<Record<string, unknown>>('SELECT * FROM alarm_notifications WHERE machine_id = $1 ORDER BY at DESC LIMIT 100', [m.id]);
      return { channels: notifier.channels, recipients: await notifier.recipients(m.id), log: rows.map(toNotification) };
    });

    app.post<{ Params: { machineId: string }; Body: AlarmRecipientInput }>('/api/machines/:machineId/alarm-notify/recipients', async (req, reply) => {
      const user = requireAdmin(req);
      const m = await getMachine(db, req.params.machineId);
      const channel = req.body?.channel;
      if (channel !== 'email' && channel !== 'sms') throw badRequest('channel must be email or sms');
      const { name, address } = clean(req.body, channel);
      const id = randomUUID();
      await db
        .transaction(async (tx) => {
          await tx.query('INSERT INTO alarm_recipients (id, machine_id, name, channel, address, enabled, created_by_name) VALUES ($1,$2,$3,$4,$5,$6,$7)', [
            id,
            m.id,
            name,
            channel,
            address,
            req.body.enabled !== false,
            user.displayName,
          ]);
          await audit(tx, user, 'alarm.recipient.add', 'machine', m.id, `Major alarms of "${m.name}" by ${channel} to ${name}`, { recipientId: id, channel, address });
        })
        .catch(unique);
      return reply.status(201).send(await recipient(id));
    });

    app.patch<{ Params: { recipientId: string }; Body: Partial<AlarmRecipientInput> }>('/api/alarm-recipients/:recipientId', async (req) => {
      const user = requireAdmin(req);
      const r = await recipient(req.params.recipientId);
      const b = req.body ?? {};
      if (b.channel !== undefined && b.channel !== r.channel) throw badRequest('The channel cannot be changed: add a new recipient');
      const { name, address } = clean({ name: b.name ?? r.name, address: b.address ?? r.address }, r.channel);
      const enabled = typeof b.enabled === 'boolean' ? b.enabled : r.enabled;
      await db
        .transaction(async (tx) => {
          await tx.query('UPDATE alarm_recipients SET name = $2, address = $3, enabled = $4 WHERE id = $1', [r.id, name, address, enabled]);
          await audit(tx, user, 'alarm.recipient.update', 'machine', r.machineId, `Alarm recipient ${name} (${r.channel})${enabled ? '' : ' switched off'}`, {
            recipientId: r.id,
            before: { name: r.name, address: r.address, enabled: r.enabled },
            after: { name, address, enabled },
          });
        })
        .catch(unique);
      return recipient(r.id);
    });

    app.delete<{ Params: { recipientId: string } }>('/api/alarm-recipients/:recipientId', async (req, reply) => {
      const user = requireAdmin(req);
      const r = await recipient(req.params.recipientId);
      await db.transaction(async (tx) => {
        await tx.query('DELETE FROM alarm_recipients WHERE id = $1', [r.id]);
        await audit(tx, user, 'alarm.recipient.remove', 'machine', r.machineId, `Removed alarm recipient ${r.name} (${r.channel})`, { recipientId: r.id, address: r.address });
      });
      return reply.status(204).send();
    });

    app.post<{ Params: { recipientId: string } }>('/api/alarm-recipients/:recipientId/test', async (req) => {
      requireAdmin(req);
      const r = await recipient(req.params.recipientId);
      const m = await getMachine(db, r.machineId);
      return notifier.test(r, m.name);
    });
  };
