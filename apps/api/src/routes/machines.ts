import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import type { MachineInput, MachineRemoval } from '@technician/api-contract';
import { requireAdmin } from '../auth.js';
import { audit } from '../audit.js';
import { badRequest, HttpError } from '../errors.js';
import { getMachine, listMachines } from '../repo.js';
import { qrLabelSvg } from '../qr.js';
import type { AppDeps } from '../app.js';

const FIELDS = ['name', 'site', 'line', 'serial', 'description'] as const;

export function cleanMachine(body: Partial<MachineInput> | undefined, requireName: boolean): Partial<MachineInput> {
  const out: Partial<MachineInput> = {};
  for (const f of FIELDS) {
    const v = body?.[f];
    if (v === undefined) continue;
    if (v !== null && typeof v !== 'string') throw badRequest(`${f} must be text`);
    const t = (v ?? '').trim();
    if (t.length > (f === 'description' ? 4000 : 200)) throw badRequest(`${f} is too long`);
    out[f] = t;
  }
  if (requireName && !out.name) throw badRequest('name is required');
  if (out.name === '') throw badRequest('name cannot be empty');
  return out;
}

/** 12 base32 characters: unguessable enough not to be enumerable, short enough for a QR. */
export const newSlug = () => randomBytes(8).toString('base64url').replace(/[-_]/g, '').slice(0, 12).toLowerCase();

export const machineRoutes =
  ({ db, config }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    // v0.17: retired machines are left out unless ?retired=include (all) or ?retired=only
    app.get<{ Querystring: { q?: string; retired?: string } }>('/api/machines', async (req) => {
      const all = await listMachines(db, req.query.q?.trim() || undefined);
      const r = req.query.retired;
      return r === 'include' ? all : r === 'only' ? all.filter((m) => m.retired) : all.filter((m) => !m.retired);
    });

    app.post<{ Body: MachineInput }>('/api/machines', async (req, reply) => {
      const user = requireAdmin(req);
      const m = cleanMachine(req.body, true);
      const id = randomUUID();
      await db.transaction(async (tx) => {
        await tx.query('INSERT INTO machines (id, public_slug, name, site, line, serial, description) VALUES ($1,$2,$3,$4,$5,$6,$7)', [
          id,
          newSlug(),
          m.name,
          m.site || null,
          m.line || null,
          m.serial || null,
          m.description || null,
        ]);
        await audit(tx, user, 'machine.create', 'machine', id, `Created machine "${m.name}"`, { ...m });
      });
      return reply.status(201).send(await getMachine(db, id));
    });

    app.get<{ Params: { id: string } }>('/api/machines/:id', async (req) => getMachine(db, req.params.id));

    app.patch<{ Params: { id: string }; Body: Partial<MachineInput> }>('/api/machines/:id', async (req) => {
      const user = requireAdmin(req);
      const before = await getMachine(db, req.params.id);
      const m = cleanMachine(req.body, false);
      const sets: string[] = [];
      const params: unknown[] = [];
      for (const f of FIELDS) {
        if (m[f] === undefined) continue;
        params.push(m[f] || null);
        sets.push(`${f} = $${params.length}`);
      }
      if (sets.length) {
        params.push(req.params.id);
        await db.transaction(async (tx) => {
          await tx.query(`UPDATE machines SET ${sets.join(', ')} WHERE id = $${params.length}`, params);
          await audit(tx, user, 'machine.update', 'machine', before.id, `Updated machine "${before.name}": ${Object.keys(m).join(', ')}`, { changes: m });
        });
      }
      return getMachine(db, req.params.id);
    });

    // what removing a machine deletes, and what prevents it (the web app shows this before asking)
    async function removal(machineId: string): Promise<MachineRemoval> {
      const { rows } = await db.query<Record<string, number | string>>(
        `SELECT
           (SELECT count(*) FROM logbook_entries WHERE machine_id = $1) AS logbook,
           (SELECT count(*) FROM maintenance_annexes WHERE machine_id = $1) AS annexes,
           (SELECT count(*) FROM write_requests WHERE machine_id = $1) AS writes,
           (SELECT count(*) FROM program_versions WHERE machine_id = $1) AS versions,
           (SELECT count(*) FROM documents WHERE machine_id = $1 AND deleted_at IS NULL) AS documents,
           (SELECT count(*) FROM loop_checks WHERE machine_id = $1) AS loop_checks,
           (SELECT count(*) FROM alarm_datasets WHERE machine_id = $1) AS alarm_datasets,
           (SELECT count(*) FROM document_drafts WHERE machine_id = $1) AS drafts,
           (SELECT count(*) FROM assistant_automations WHERE machine_id = $1) AS automations,
           (SELECT count(*) FROM upload_tokens WHERE machine_id = $1) AS tokens,
           (SELECT count(*) FROM online_configs WHERE machine_id = $1) AS online`,
        [machineId],
      );
      const n = (k: string) => Number(rows[0]?.[k] ?? 0);
      const blockers = { logbookEntries: n('logbook'), maintenanceAnnexes: n('annexes'), writeRequests: n('writes') };
      const canRemove = blockers.logbookEntries === 0 && blockers.maintenanceAnnexes === 0 && blockers.writeRequests === 0;
      const m = await getMachine(db, machineId);
      return {
        canRemove,
        exportRequired: !canRemove,
        graceDays: config.deletionGraceDays ?? 30,
        ...(m.deletion ? { pending: m.deletion } : {}),
        blockers,
        deletes: {
          versions: n('versions'),
          documents: n('documents'),
          loopChecks: n('loop_checks'),
          alarmDatasets: n('alarm_datasets'),
          documentDrafts: n('drafts'),
          automations: n('automations'),
          uploadTokens: n('tokens'),
          onlineConnection: n('online') > 0,
        },
      };
    }

    app.get<{ Params: { id: string } }>('/api/machines/:id/removal', async (req) => {
      requireAdmin(req);
      const m = await getMachine(db, req.params.id);
      return removal(m.id);
    });

    app.delete<{ Params: { id: string } }>('/api/machines/:id', async (req, reply) => {
      const user = requireAdmin(req);
      const m = await getMachine(db, req.params.id);
      const r = await removal(m.id);
      // Logbook entries are never deleted, so neither is a machine that has some.
      if (r.blockers.logbookEntries) throw new HttpError(409, 'conflict', 'This machine has logbook entries and cannot be deleted');
      // maintenance annexes are kept (10-year retention), so neither is their machine
      if (r.blockers.maintenanceAnnexes) throw new HttpError(409, 'conflict', 'This machine has maintenance annexes and cannot be deleted');
      // the record of values written to the machine is kept like the logbook
      if (r.blockers.writeRequests) throw new HttpError(409, 'conflict', 'This machine has a record of written values and cannot be deleted');
      // (v0.17: such machines are deleted through POST /api/machines/:id/deletion: export first, then a grace period)
      await db.transaction(async (tx) => {
        await tx.query('DELETE FROM machines WHERE id = $1', [m.id]);
        await tx.query(
          `INSERT INTO deleted_machines (machine_id, name, site, line, serial, requested_at, requested_by_name, counts)
           VALUES ($1,$2,$3,$4,$5,now(),$6,$7::jsonb) ON CONFLICT (machine_id) DO NOTHING`,
          [m.id, m.name, m.site ?? null, m.line ?? null, m.serial ?? null, user.displayName, JSON.stringify({ ...r.deletes, onlineConnection: r.deletes.onlineConnection ? 1 : 0 })],
        );
        await audit(tx, user, 'machine.delete', 'machine', m.id, `Deleted machine "${m.name}"`, { name: m.name, serial: m.serial ?? null, deleted: r.deletes });
      });
      return reply.status(204).send();
    });

    app.get<{ Params: { id: string } }>('/api/machines/:id/qr.svg', async (req, reply) => {
      const m = await getMachine(db, req.params.id);
      const svg = await qrLabelSvg(`${config.publicBaseUrl}/m/${m.publicSlug}`, m.name, [m.site, m.line, m.serial].filter(Boolean).join(' · '));
      return reply.type('image/svg+xml').header('Cache-Control', 'private, max-age=300').send(svg);
    });
  };
