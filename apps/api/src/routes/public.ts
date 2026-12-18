import type { FastifyPluginAsync } from 'fastify';
import type { MachineCompliance, PublicMachineR1 } from '@technician/api-contract';
import { notFound } from '../errors.js';
import { cycloneDx } from '../lifecycle/installed.js';
import { listDocuments } from '../repo.js';
import { sendDocument } from './documents.js';
import type { AppDeps } from '../app.js';

/**
 * QR landing data without login: machine name, compliance data (nameplate / DoC) and PUBLIC documents
 * only; the hardware SBOM only when the machine's publicSbom is set.
 * Never code, versions, logbook, internal documents or internal ids (engineering rule "QR labels").
 */
export const publicRoutes =
  ({ db, files, versions, config }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    async function machineBySlug(slug: string) {
      if (!/^[a-z0-9]{6,32}$/.test(slug)) throw notFound('Machine');
      const { rows } = await db.query<{ id: string; name: string; site: string | null; line: string | null; serial: string | null; compliance: unknown; latest_version: string | null }>(
        `SELECT m.id, m.name, m.site, m.line, m.serial, m.compliance,
           (SELECT v.id FROM program_versions v WHERE v.machine_id = m.id ORDER BY v.seq DESC LIMIT 1) AS latest_version
         FROM machines m WHERE m.public_slug = $1`,
        [slug],
      );
      const r = rows[0];
      if (!r) throw notFound('Machine');
      const compliance = ((typeof r.compliance === 'string' ? JSON.parse(r.compliance) : r.compliance) ?? {}) as MachineCompliance;
      return { ...r, compliance };
    }

    app.get<{ Params: { slug: string } }>('/api/public/m/:slug', async (req): Promise<PublicMachineR1> => {
      const m = await machineBySlug(req.params.slug);
      const docs = await listDocuments(db, m.id, true);
      const { publicSbom, ...compliance } = m.compliance;
      return {
        name: m.name,
        site: m.site ?? undefined,
        line: m.line ?? undefined,
        serial: m.serial ?? undefined,
        compliance,
        hasSbom: publicSbom === true && !!m.latest_version,
        documents: docs.map(({ id, title, category, fileName, contentType, bytes, createdAt, version, sha256, aiGenerated }) => ({
          ...(aiGenerated ? { aiGenerated: true } : {}),
          id,
          title,
          category,
          fileName,
          contentType,
          bytes,
          createdAt,
          version,
          sha256,
        })),
      };
    });

    app.get<{ Params: { slug: string } }>('/api/public/m/:slug/sbom', async (req, reply) => {
      const m = await machineBySlug(req.params.slug);
      if (m.compliance.publicSbom !== true || !m.latest_version) throw notFound('SBOM');
      const { model } = await versions.get(m.latest_version);
      const bom = cycloneDx({ id: m.id, name: m.name, serial: m.serial ?? undefined, manufacturer: m.compliance.manufacturer, model: m.compliance.model }, model.hardware, {
        appVersion: config.version,
        publicView: true,
      });
      return reply.type('application/vnd.cyclonedx+json').send(JSON.stringify(bom, null, 2));
    });

    app.get<{ Params: { slug: string; docId: string } }>('/api/public/m/:slug/documents/:docId/file', async (req, reply) => {
      const m = await machineBySlug(req.params.slug);
      const doc = (await listDocuments(db, m.id, true)).find((d) => d.id === req.params.docId);
      if (!doc) throw notFound('Document');
      return sendDocument(reply, files, doc);
    });
  };
