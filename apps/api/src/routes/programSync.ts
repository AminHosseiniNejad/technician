import type { FastifyPluginAsync } from 'fastify';
import type { ProgramStatus, UploadToken, UploadTokenCreated } from '@technician/api-contract';
import { requireAdmin, requireUser } from '../auth.js';
import { audit } from '../audit.js';
import { getMachine } from '../repo.js';
import { cleanTokenName, createUploadToken, getUploadToken, listUploadTokens } from '../uploadTokens.js';
import { confirmBaseline, programStatus } from '../programSync.js';
import type { AppDeps } from '../app.js';
import { HttpError } from '../errors.js';
import { buildKit, helperScript, SAFE_URL } from '../tiaExportKit.js';

type M = { Params: { machineId: string } };

/**
 * v0.6 program sync: upload tokens for the export helper, program status (logged changes after the latest upload,
 * checksum drift) and confirming the version the CPU runs. Read-only towards the PLC like everything else.
 */
export const programSyncRoutes =
  ({ db, versions, config }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    // ---------------------------------------------------------------- upload tokens (admin)

    app.post<M & { Body: { name?: string } }>('/api/machines/:machineId/upload-tokens', async (req, reply): Promise<UploadTokenCreated> => {
      const user = requireAdmin(req);
      const machine = await getMachine(db, req.params.machineId);
      const name = cleanTokenName(req.body?.name);
      const created = await db.transaction(async (tx) => {
        const t = await createUploadToken(tx, machine.id, name, user);
        await audit(tx, user, 'upload-token.create', 'upload-token', t.id, `Created upload token "${name}" for "${machine.name}"`, { machineId: machine.id, name });
        return t;
      });
      return reply.status(201).send(created);
    });

    // v0.14: the TIA export kit (helper + launcher with a fresh upload token) for the engineering PC
    app.post<M>('/api/machines/:machineId/tia-export-kit', async (req, reply) => {
      const user = requireAdmin(req);
      const machine = await getMachine(db, req.params.machineId);
      const apiUrl = config.publicBaseUrl;
      if (!SAFE_URL.test(apiUrl)) throw new HttpError(409, 'bad-public-url', 'PUBLIC_BASE_URL must be a plain http(s) address for the export kit');
      try {
        helperScript();
      } catch (e) {
        throw new HttpError(409, 'helper-missing', (e as Error).message);
      }
      const createdAt = new Date().toISOString();
      const name = `TIA export kit ${createdAt.slice(0, 16).replace('T', ' ')} UTC`;
      const created = await db.transaction(async (tx) => {
        const t = await createUploadToken(tx, machine.id, name, user);
        await audit(tx, user, 'upload-token.create', 'upload-token', t.id, `Created upload token "${name}" for "${machine.name}" (TIA export kit)`, { machineId: machine.id, name, kit: true });
        return t;
      });
      const zip = buildKit({ apiUrl, machineId: machine.id, machineName: machine.name, token: created.token, createdAt });
      return reply
        .header('content-type', 'application/zip')
        .header('content-disposition', 'attachment; filename="Technician-TIA-export.zip"')
        .header('cache-control', 'no-store')
        .send(Buffer.from(zip));
    });

    app.get<M>('/api/machines/:machineId/upload-tokens', async (req): Promise<UploadToken[]> => {
      requireAdmin(req);
      const machine = await getMachine(db, req.params.machineId);
      return listUploadTokens(db, machine.id);
    });

    app.delete<{ Params: { id: string } }>('/api/upload-tokens/:id', async (req, reply) => {
      const user = requireAdmin(req);
      const t = await getUploadToken(db, req.params.id);
      if (!t.revokedAt) {
        await db.transaction(async (tx) => {
          await tx.query('UPDATE upload_tokens SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL', [t.id]);
          await audit(tx, user, 'upload-token.revoke', 'upload-token', t.id, `Revoked upload token "${t.name}"`, { machineId: t.machineId, name: t.name });
        });
      }
      return reply.status(204).send();
    });

    // ---------------------------------------------------------------- program status

    app.get<M>('/api/machines/:machineId/program-status', async (req): Promise<ProgramStatus> => {
      requireUser(req);
      const machine = await getMachine(db, req.params.machineId);
      return programStatus({ db, versions }, machine.id);
    });

    app.post<M & { Body: { versionId?: string } }>('/api/machines/:machineId/program-status/confirm', async (req): Promise<ProgramStatus> => {
      const user = requireAdmin(req);
      const machine = await getMachine(db, req.params.machineId);
      await confirmBaseline({ db, versions }, machine.id, req.body?.versionId, user, 'TIA Portal compare: project and CPU equal');
      return programStatus({ db, versions }, machine.id);
    });
  };
