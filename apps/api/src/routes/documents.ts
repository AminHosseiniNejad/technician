import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import type { DocumentVisibility, MachineDocument } from '@technician/api-contract';
import { requireAdmin } from '../auth.js';
import { audit } from '../audit.js';
import { badRequest } from '../errors.js';
import { getDocument, getMachine, listDocuments } from '../repo.js';
import { readMultipart } from '../upload.js';
import type { AppDeps } from '../app.js';
import type { FileStore } from '../fileStore.js';

export const CATEGORIES = ['manual', 'circuit-diagram', 'doc', 'handover-report', 'loop-check', 'other'];
const VISIBILITY: DocumentVisibility[] = ['public', 'internal'];

/** Types a browser may render inline. Everything else (HTML, SVG, Office...) downloads, so uploads cannot run script. */
const INLINE = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'text/plain']);

export async function sendDocument(reply: FastifyReply, files: FileStore, doc: MachineDocument) {
  const data = await files.get(doc.sha256);
  const inline = INLINE.has(doc.contentType);
  const ascii = doc.fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return reply
    .type(inline ? doc.contentType : 'application/octet-stream')
    .header('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(doc.fileName)}`)
    .header('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox")
    .header('Cache-Control', 'private, max-age=3600')
    .send(data);
}

export const documentRoutes =
  ({ db, files }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    app.get<{ Params: { id: string } }>('/api/machines/:id/documents', async (req) => {
      await getMachine(db, req.params.id);
      return listDocuments(db, req.params.id);
    });

    /** Upload a document; the same title again creates the next version and keeps the old one. */
    app.post<{ Params: { id: string } }>('/api/machines/:id/documents', async (req, reply) => {
      const user = requireAdmin(req);
      await getMachine(db, req.params.id);
      const { files: uploaded, fields } = await readMultipart(req);
      const file = uploaded[0];
      if (!file || uploaded.length !== 1) throw badRequest('Exactly one file expected');
      const title = (fields.title ?? '').trim() || file.filename.replace(/^.*[\\/]/, '');
      if (title.length > 200) throw badRequest('title is too long');
      const category = fields.category || 'other';
      if (!CATEGORIES.includes(category)) throw badRequest(`category must be one of ${CATEGORIES.join(', ')}`);
      const visibility = (fields.visibility || 'internal') as DocumentVisibility;
      if (!VISIBILITY.includes(visibility)) throw badRequest('visibility must be public or internal');
      // declared by the uploader: made with AI outside Technician (AI Act Art. 50 marking in the list and QR page)
      const aiGenerated = fields.aiGenerated === 'true';

      const sha256 = await files.put(file.data);
      const id = randomUUID();
      await db.transaction(async (tx) => {
        const { rows } = await tx.query<{ next: number }>(
          'SELECT coalesce(max(version), 0) + 1 AS next FROM documents WHERE machine_id = $1 AND lower(title) = lower($2) AND deleted_at IS NULL',
          [req.params.id, title],
        );
        await tx.query(
          `INSERT INTO documents (id, machine_id, title, category, visibility, file_name, content_type, bytes, sha256, version, created_by, ai_generated)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [id, req.params.id, title, category, visibility, file.filename.replace(/^.*[\\/]/, ''), file.mimetype || 'application/octet-stream', file.data.length, sha256, rows[0]!.next, user.id, aiGenerated],
        );
        await audit(tx, user, 'document.upload', 'document', id, `Uploaded document "${title}" version ${rows[0]!.next}`, {
          machineId: req.params.id,
          category,
          visibility,
          aiGenerated,
          sha256,
          bytes: file.data.length,
        });
      });
      return reply.status(201).send(await getDocument(db, id));
    });

    app.get<{ Params: { id: string } }>('/api/documents/:id/file', async (req, reply) => sendDocument(reply, files, await getDocument(db, req.params.id)));

    app.patch<{ Params: { id: string }; Body: { title?: string; category?: string; visibility?: DocumentVisibility } }>('/api/documents/:id', async (req) => {
      const user = requireAdmin(req);
      const doc = await getDocument(db, req.params.id);
      const b = req.body ?? {};
      if (b.category !== undefined && !CATEGORIES.includes(b.category)) throw badRequest('bad category');
      if (b.visibility !== undefined && !VISIBILITY.includes(b.visibility)) throw badRequest('bad visibility');
      const title = b.title?.trim();
      if (title !== undefined && (!title || title.length > 200)) throw badRequest('bad title');
      // Metadata applies to every version of the document (same machine and title).
      await db.transaction(async (tx) => {
        await tx.query(
          `UPDATE documents SET title = coalesce($1, title), category = coalesce($2, category), visibility = coalesce($3, visibility)
           WHERE machine_id = $4 AND lower(title) = lower($5) AND deleted_at IS NULL`,
          [title ?? null, b.category ?? null, b.visibility ?? null, doc.machineId, doc.title],
        );
        await audit(tx, user, 'document.update', 'document', doc.id, `Updated document "${doc.title}"`, {
          machineId: doc.machineId,
          changes: { title, category: b.category, visibility: b.visibility },
        });
      });
      return getDocument(db, req.params.id);
    });

    /** Soft delete: rows stay for the audit trail; files stay in the store. */
    app.delete<{ Params: { id: string } }>('/api/documents/:id', async (req, reply) => {
      const user = requireAdmin(req);
      const doc = await getDocument(db, req.params.id);
      await db.transaction(async (tx) => {
        await tx.query('UPDATE documents SET deleted_at = now() WHERE machine_id = $1 AND lower(title) = lower($2) AND deleted_at IS NULL', [doc.machineId, doc.title]);
        await audit(tx, user, 'document.delete', 'document', doc.id, `Deleted document "${doc.title}"`, { machineId: doc.machineId });
      });
      return reply.status(204).send();
    });
  };
