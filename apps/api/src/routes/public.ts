import type { FastifyPluginAsync } from 'fastify';
import type { PublicMachine } from '@technician/api-contract';
import { notFound } from '../errors.js';
import { listDocuments } from '../repo.js';
import { sendDocument } from './documents.js';
import type { AppDeps } from '../app.js';

/**
 * QR landing data without login. Shows the machine name and PUBLIC documents only.
 * Never code, versions, internal documents or ids (engineering rule "QR labels").
 */
export const publicRoutes =
  ({ db, files }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    async function machineBySlug(slug: string) {
      if (!/^[a-z0-9]{6,32}$/.test(slug)) throw notFound('Machine');
      const { rows } = await db.query<{ id: string; name: string; site: string | null; line: string | null; serial: string | null }>(
        'SELECT id, name, site, line, serial FROM machines WHERE public_slug = $1',
        [slug],
      );
      if (!rows[0]) throw notFound('Machine');
      return rows[0];
    }

    app.get<{ Params: { slug: string } }>('/api/public/m/:slug', async (req): Promise<PublicMachine> => {
      const m = await machineBySlug(req.params.slug);
      const docs = await listDocuments(db, m.id, true);
      return {
        name: m.name,
        site: m.site ?? undefined,
        line: m.line ?? undefined,
        serial: m.serial ?? undefined,
        documents: docs.map(({ id, title, category, fileName, contentType, bytes, createdAt }) => ({ id, title, category, fileName, contentType, bytes, createdAt })),
      };
    });

    app.get<{ Params: { slug: string; docId: string } }>('/api/public/m/:slug/documents/:docId/file', async (req, reply) => {
      const m = await machineBySlug(req.params.slug);
      const doc = (await listDocuments(db, m.id, true)).find((d) => d.id === req.params.docId);
      if (!doc) throw notFound('Document');
      return sendDocument(reply, files, doc);
    });
  };
