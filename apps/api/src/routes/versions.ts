import type { FastifyPluginAsync } from 'fastify';
import type { VersionDetail } from '@technician/api-contract';
import { requireAdmin } from '../auth.js';
import { audit } from '../audit.js';
import { badRequest } from '../errors.js';
import { storeVersion } from '../storeVersion.js';
import { getMachine, getVersionSummary, toVersion, VERSION_COLUMNS, type VersionRow } from '../repo.js';
import { readMultipart, toExportFiles } from '../upload.js';
import type { AppDeps } from '../app.js';

export const versionRoutes =
  ({ db, config, versions }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    app.get<{ Params: { id: string } }>('/api/machines/:id/versions', async (req) => {
      await getMachine(db, req.params.id);
      const { rows } = await db.query<VersionRow>(
        `SELECT ${VERSION_COLUMNS} FROM program_versions v LEFT JOIN users u ON u.id = v.created_by
         WHERE v.machine_id = $1 ORDER BY v.seq DESC`,
        [req.params.id],
      );
      return rows.map(toVersion);
    });

    /** Upload a customer export: parse, then store as the next program version. */
    app.post<{ Params: { id: string } }>('/api/machines/:id/versions', async (req, reply) => {
      const user = requireAdmin(req);
      await getMachine(db, req.params.id);
      const { files, fields } = await readMultipart(req);
      if (!files.length) throw badRequest('No files uploaded');
      const input = toExportFiles(files, config.maxUploadMb * 1024 * 1024);

      const id = await storeVersion(db, req.params.id, input, fields.label?.trim().slice(0, 200) || null, user.id);
      req.log.info({ machine: req.params.id, version: id, files: input.length, }, 'program version stored');
      const summary = await getVersionSummary(db, id);
      await audit(db, user, 'version.upload', 'version', id, `Uploaded program version ${summary.seq}${summary.label ? ` (${summary.label})` : ''}`, {
        machineId: req.params.id,
        seq: summary.seq,
        exportHash: summary.exportHash,
        tool: summary.tool,
        files: input.length,
      });
      return reply.status(201).send(summary);
    });

    app.get<{ Params: { vid: string } }>('/api/versions/:vid', async (req): Promise<VersionDetail> => {
      const summary = await getVersionSummary(db, req.params.vid);
      const { model } = await versions.get(req.params.vid);
      return { ...summary, files: model.source.files, diagnostics: model.diagnostics };
    });
  };
