import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import type { DeletedMachine, MachineDeletionInput } from '@tagzon/api-contract';
import { requireAdmin } from '../auth.js';
import { audit } from '../audit.js';
import { badRequest, HttpError } from '../errors.js';
import { buildMachineExport, DELETION_EXPORT_MAX_AGE_MS, protectedCounts, recordsFingerprint } from '../machineLifecycle.js';
import { getMachine } from '../repo.js';
import type { AppDeps } from '../app.js';

/**
 * v0.17 retiring and deleting machines (admin only); see MachineDeletionInput in the contract. Retiring keeps every
 * record, readable, and makes the machine read-only. Deleting a machine with protected records (logbook, maintenance
 * annexes, written values) needs a fresh export of it, the typed name and a reason, and happens after a grace period
 * during which it can be cancelled; the deleted_machines record and the audit log keep who, when, why and the export's hash.
 */
export const machineLifecycleRoutes =
  ({ db, files, config }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    const graceDays = config.deletionGraceDays ?? 30;

    /** Switch off what keeps working for a machine on its own: the online connection (gateway) and automations. */
    const switchOff = async (tx: Pick<typeof db, 'query'>, machineId: string) => {
      const a = await tx.query('UPDATE online_configs SET enabled = false WHERE machine_id = $1 AND enabled RETURNING machine_id', [machineId]);
      const b = await tx.query('UPDATE assistant_automations SET enabled = false WHERE machine_id = $1 AND enabled RETURNING id', [machineId]);
      return { onlineStopped: a.rows.length > 0, automationsStopped: b.rows.length };
    };

    app.post<{ Params: { id: string }; Body: { reason?: string } | undefined }>('/api/machines/:id/retire', async (req) => {
      const user = requireAdmin(req);
      const m = await getMachine(db, req.params.id);
      if (m.retired) return m;
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
      if (reason.length > 1000) throw badRequest('reason is too long (1000 characters at most)');
      await db.transaction(async (tx) => {
        await tx.query('UPDATE machines SET retired_at = now(), retired_by_name = $2, retired_reason = $3 WHERE id = $1', [m.id, user.displayName, reason || null]);
        const off = await switchOff(tx, m.id);
        await audit(tx, user, 'machine.retire', 'machine', m.id, `Retired machine "${m.name}"${reason ? `: ${reason}` : ''}`, { reason: reason || null, ...off });
      });
      return getMachine(db, m.id);
    });

    app.post<{ Params: { id: string } }>('/api/machines/:id/reinstate', async (req) => {
      const user = requireAdmin(req);
      const m = await getMachine(db, req.params.id);
      if (m.deletion) throw new HttpError(409, 'conflict', 'Cancel the pending deletion first');
      if (!m.retired) return m;
      await db.transaction(async (tx) => {
        await tx.query('UPDATE machines SET retired_at = NULL, retired_by_name = NULL, retired_reason = NULL WHERE id = $1', [m.id]);
        await audit(tx, user, 'machine.reinstate', 'machine', m.id, `Reinstated machine "${m.name}"`, { retiredAt: m.retired?.at ?? null });
      });
      return getMachine(db, m.id);
    });

    app.get<{ Params: { id: string } }>('/api/machines/:id/export.zip', async (req, reply) => {
      const user = requireAdmin(req);
      const m = await getMachine(db, req.params.id);
      const x = await buildMachineExport(db, files, m.id, { username: user.username }, config.version);
      await db.transaction(async (tx) => {
        await tx.query(
          'INSERT INTO machine_exports (id, machine_id, sha256, bytes, fingerprint, counts, created_by, created_by_name) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8)',
          [randomUUID(), m.id, x.sha256, x.zip.length, x.fingerprint, JSON.stringify(x.counts), user.id, user.displayName],
        );
        await audit(tx, user, 'machine.export', 'machine', m.id, `Exported machine "${m.name}" (${x.zip.length} bytes)`, { sha256: x.sha256, counts: x.counts });
      });
      return reply
        .type('application/zip')
        .header('Content-Disposition', `attachment; filename="${x.fileName}"`)
        .header('X-Tagzon-Export-Sha256', x.sha256)
        // v0.21: also the old name, for a web app still cached from before the rename to Tagzon
        .header('X-Technician-Export-Sha256', x.sha256)
        .header('Access-Control-Expose-Headers', 'X-Tagzon-Export-Sha256, X-Technician-Export-Sha256')
        .header('Cache-Control', 'no-store')
        .send(x.zip);
    });

    app.post<{ Params: { id: string }; Body: MachineDeletionInput }>('/api/machines/:id/deletion', async (req) => {
      const user = requireAdmin(req);
      const m = await getMachine(db, req.params.id);
      if (m.deletion) throw new HttpError(409, 'conflict', 'A deletion of this machine is already pending');
      const b = req.body ?? ({} as MachineDeletionInput);
      if (typeof b.confirmName !== 'string' || b.confirmName.trim() !== m.name.trim()) throw badRequest('The typed name does not match the machine name');
      const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
      if (reason.length < 10) throw badRequest('Give a reason (10 characters at least)');
      if (reason.length > 1000) throw badRequest('reason is too long (1000 characters at most)');
      const p = await protectedCounts(db, m.id);
      const exportRequired = p.logbookEntries + p.maintenanceAnnexes + p.writeRequests > 0;
      let exportSha256: string | null = null;
      if (exportRequired) {
        const sha = typeof b.exportSha256 === 'string' ? b.exportSha256.toLowerCase() : '';
        if (!/^[a-f0-9]{64}$/.test(sha)) throw new HttpError(409, 'export-required', 'Download the machine export first');
        const { rows } = await db.query<{ fingerprint: string; created_at: unknown }>(
          'SELECT fingerprint, created_at FROM machine_exports WHERE machine_id = $1 AND sha256 = $2 AND created_by = $3 ORDER BY created_at DESC LIMIT 1',
          [m.id, sha, user.id],
        );
        const e = rows[0];
        if (!e) throw new HttpError(409, 'export-required', 'That export is not known: download the machine export again');
        const madeAt = e.created_at instanceof Date ? e.created_at : new Date(String(e.created_at));
        if (Date.now() - madeAt.getTime() > DELETION_EXPORT_MAX_AGE_MS)
          throw new HttpError(409, 'export-required', 'The export is older than 24 hours: download it again');
        if (e.fingerprint !== (await recordsFingerprint(db, m.id))) throw new HttpError(409, 'export-required', 'Records changed after the export: download it again');
        exportSha256 = sha;
      }
      const due = new Date(Date.now() + graceDays * 86_400_000);
      await db.transaction(async (tx) => {
        await tx.query(
          `UPDATE machines SET retired_at = coalesce(retired_at, now()), retired_by_name = coalesce(retired_by_name, $2), retired_reason = coalesce(retired_reason, $3),
             deletion_requested_at = now(), deletion_due_at = $4, deletion_by_name = $2, deletion_reason = $3, deletion_export_sha256 = $5
           WHERE id = $1`,
          [m.id, user.displayName, reason, due.toISOString(), exportSha256],
        );
        const off = await switchOff(tx, m.id);
        await audit(tx, user, 'machine.deletion.request', 'machine', m.id, `Asked to delete machine "${m.name}" on ${due.toISOString().slice(0, 10)}: ${reason}`, {
          reason,
          dueAt: due.toISOString(),
          exportSha256,
          protected: p,
          ...off,
        });
      });
      return getMachine(db, m.id);
    });

    app.delete<{ Params: { id: string } }>('/api/machines/:id/deletion', async (req) => {
      const user = requireAdmin(req);
      const m = await getMachine(db, req.params.id);
      if (!m.deletion) return m;
      await db.transaction(async (tx) => {
        await tx.query(
          'UPDATE machines SET deletion_requested_at = NULL, deletion_due_at = NULL, deletion_by_name = NULL, deletion_reason = NULL, deletion_export_sha256 = NULL WHERE id = $1',
          [m.id],
        );
        await audit(tx, user, 'machine.deletion.cancel', 'machine', m.id, `Cancelled the deletion of machine "${m.name}" (it stays retired)`, { requested: m.deletion });
      });
      return getMachine(db, m.id);
    });

    app.get('/api/deleted-machines', async (req): Promise<DeletedMachine[]> => {
      requireAdmin(req);
      const { rows } = await db.query<Record<string, unknown>>('SELECT * FROM deleted_machines ORDER BY deleted_at DESC LIMIT 500');
      const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : new Date(String(d)).toISOString());
      const opt = (v: unknown) => (v === null || v === undefined || v === '' ? undefined : String(v));
      return rows.map((r) => ({
        machineId: String(r.machine_id),
        name: String(r.name),
        site: opt(r.site),
        line: opt(r.line),
        serial: opt(r.serial),
        requestedAt: r.requested_at ? iso(r.requested_at) : undefined,
        requestedByName: String(r.requested_by_name),
        reason: opt(r.reason),
        exportSha256: opt(r.export_sha256),
        deletedAt: iso(r.deleted_at),
        counts: (typeof r.counts === 'string' ? JSON.parse(r.counts) : r.counts) as Record<string, number>,
      }));
    });
  };
