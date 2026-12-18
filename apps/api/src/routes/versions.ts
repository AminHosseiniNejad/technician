import type { FastifyPluginAsync } from 'fastify';
import type { ExportManifest, VersionDetail, VersionSummary } from '@technician/api-contract';
import { requireAdmin } from '../auth.js';
import { audit, type AuditActor } from '../audit.js';
import { badRequest, HttpError } from '../errors.js';
import { storeVersion } from '../storeVersion.js';
import { getMachine, getVersionSummary, toVersion, VERSION_COLUMNS, type VersionRow } from '../repo.js';
import { readMultipart, toExportFiles } from '../upload.js';
import { authenticateUploadToken } from '../uploadTokens.js';
import { confirmBaseline } from '../programSync.js';
import type { AppDeps } from '../app.js';

const MAX_MANIFEST_CHARS = 512 * 1024;
const SOURCE = /^[a-z0-9][a-z0-9._-]{0,49}$/i;

/** v0.6 additive fields: the export helper's manifest and the upload source on the version detail. */
export type VersionDetailV6 = VersionDetail & { manifest?: ExportManifest; source?: string };
/** v0.6: the upload response tells whether confirmOnline=1 took the current checksums as the baseline. */
export type UploadResponse = VersionSummary & { confirmedOnline?: boolean; confirmMessage?: string };

function parseManifest(raw: string | undefined): unknown {
  if (raw === undefined || raw.trim() === '') return undefined;
  if (raw.length > MAX_MANIFEST_CHARS) throw badRequest('manifest is too large');
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    throw badRequest('manifest must be JSON (the export helper\'s manifest.json)');
  }
  if (!m || typeof m !== 'object' || Array.isArray(m)) throw badRequest('manifest must be a JSON object');
  return m;
}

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

    /**
     * Upload a customer export: parse, then store as the next program version.
     * An admin session, or (v0.6) `Authorization: Bearer <upload token>` of this machine (the export helper).
     */
    app.post<{ Params: { id: string } }>('/api/machines/:id/versions', async (req, reply) => {
      let actor: AuditActor;
      let userId: string | null = null;
      let token: { id: string; name: string } | undefined;
      if (req.user) {
        const user = requireAdmin(req);
        actor = user;
        userId = user.id;
      } else {
        token = await authenticateUploadToken(db, req.headers.authorization, req.params.id);
        actor = { id: null, displayName: token.name };
      }
      await getMachine(db, req.params.id);
      const { files, fields } = await readMultipart(req);
      if (!files.length) throw badRequest('No files uploaded');
      const source = fields.source?.trim() || null;
      if (source && !SOURCE.test(source)) throw badRequest('source: letters, digits, ".", "_" and "-" (max 50)');
      const manifest = parseManifest(fields.manifest);
      const confirmOnline = ['1', 'true', 'yes'].includes((fields.confirmOnline ?? '').trim().toLowerCase());
      const input = toExportFiles(files, config.maxUploadMb * 1024 * 1024);

      const id = await storeVersion(db, req.params.id, input, fields.label?.trim().slice(0, 200) || null, userId, {
        source,
        manifest,
        createdByLabel: token?.name ?? null,
        uploadTokenId: token?.id ?? null,
      });
      req.log.info({ machine: req.params.id, version: id, files: input.length, token: token?.id }, 'program version stored');
      const summary = await getVersionSummary(db, id);
      await audit(db, actor, 'version.upload', 'version', id, `Uploaded program version ${summary.seq}${summary.label ? ` (${summary.label})` : ''}${token ? ` with upload token "${token.name}"` : ''}`, {
        machineId: req.params.id,
        seq: summary.seq,
        exportHash: summary.exportHash,
        tool: summary.tool,
        files: input.length,
        ...(token ? { uploadTokenId: token.id } : {}),
        ...(source ? { source } : {}),
        ...(manifest ? { manifest: true } : {}),
      });
      const out: UploadResponse = { ...summary };
      if (confirmOnline) {
        // The operator ticked "project and CPU compared equal" in the export helper.
        try {
          await confirmBaseline({ db, versions }, req.params.id, id, actor ?? { displayName: '-' }, token ? 'export helper: project and CPU compared equal' : 'upload: project and CPU compared equal');
          out.confirmedOnline = true;
        } catch (err) {
          if (!(err instanceof HttpError) || err.status !== 409) throw err;
          out.confirmedOnline = false;
          out.confirmMessage = (err as Error).message;
        }
      }
      return reply.status(201).send(out);
    });

    app.get<{ Params: { vid: string } }>('/api/versions/:vid', async (req): Promise<VersionDetailV6> => {
      const summary = await getVersionSummary(db, req.params.vid);
      const { model } = await versions.get(req.params.vid);
      const extra = (await db.query<{ manifest: unknown; source: string | null }>('SELECT manifest, source FROM program_versions WHERE id = $1', [summary.id])).rows[0];
      const out: VersionDetailV6 = { ...summary, files: model.source.files, diagnostics: model.diagnostics };
      if (extra?.manifest) out.manifest = (typeof extra.manifest === 'string' ? JSON.parse(extra.manifest) : extra.manifest) as ExportManifest;
      if (extra?.source) out.source = extra.source;
      return out;
    });
  };
