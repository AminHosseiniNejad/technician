import { createHash } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import { zipSync, type Zippable } from 'fflate';
import { requireAdmin } from '../auth.js';
import { allAuditEvents, audit, verifyAudit } from '../audit.js';
import { exportLogbook } from '../logbook.js';
import { DOCUMENT_COLUMNS, listMachines, toDocument, toVersion, VERSION_COLUMNS, type DocumentRow, type VersionRow } from '../repo.js';
import { listUsers } from './users.js';
import type { AppDeps } from '../app.js';

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const safeName = (s: string) => s.replace(/[^\w.\- ]+/g, '_').replace(/^\.+/, '_').slice(0, 150) || 'file';

/**
 * Full data export (admin): everything the customer owns, as one zip with a
 * manifest listing the SHA-256 of every file. Built in memory.
 */
export const exportRoutes =
  ({ db, files, config }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    app.get('/api/export', async (req, reply) => {
      const user = requireAdmin(req);
      // Logged first, so the export contains its own audit event.
      await audit(db, user, 'export.create', 'export', null, 'Exported all data');

      const out: Record<string, Uint8Array> = {};
      const put = (name: string, data: Uint8Array | string) => {
        out[name] = typeof data === 'string' ? new TextEncoder().encode(data) : data;
      };
      const putJson = (name: string, v: unknown) => put(name, JSON.stringify(v, null, 2));

      const machines = await listMachines(db);
      putJson('machines.json', machines);
      const users = await listUsers(db);
      putJson('users.json', users);

      const versions = await db.query<VersionRow & { model: unknown }>(
        `SELECT ${VERSION_COLUMNS}, v.model FROM program_versions v LEFT JOIN users u ON u.id = v.created_by ORDER BY v.machine_id, v.seq`,
      );
      for (const v of versions.rows) {
        const model = typeof v.model === 'string' ? JSON.parse(v.model) : v.model;
        putJson(`versions/${v.id}.json`, { version: toVersion(v), model });
      }

      // Every document version, including deleted ones (marked), with its file.
      const docs = await db.query<DocumentRow & { deleted_at: unknown }>(
        `SELECT ${DOCUMENT_COLUMNS}, d.deleted_at FROM documents d LEFT JOIN users u ON u.id = d.created_by ORDER BY d.machine_id, lower(d.title), d.version`,
      );
      const docIndex = [];
      for (const d of docs.rows) {
        const doc = toDocument(d);
        const file = `documents/${doc.id}/${safeName(doc.fileName)}`;
        put(file, await files.get(doc.sha256));
        docIndex.push({ ...doc, deletedAt: d.deleted_at ? new Date(d.deleted_at as string | Date).toISOString() : undefined, file });
      }
      putJson('documents/index.json', docIndex);

      const logbook = await exportLogbook(db);
      for (const p of logbook.photos) put(`photos/${p.id}.${EXT[p.content_type] ?? 'bin'}`, await files.get(p.sha256));
      putJson('logbook.json', logbook.entries);

      const auditEvents = await allAuditEvents(db);
      putJson('audit.json', auditEvents);

      const manifest = {
        format: 'technician-export',
        formatVersion: 1,
        appVersion: config.version,
        exportedAt: new Date().toISOString(),
        exportedBy: user.username,
        counts: {
          machines: machines.length,
          users: users.length,
          versions: versions.rows.length,
          documents: docs.rows.length,
          logbookEntries: logbook.entries.length,
          logbookRevisions: logbook.entries.reduce((n, e) => n + e.revisions.length, 0),
          photos: logbook.photos.length,
          auditEvents: auditEvents.length,
        },
        audit: await verifyAudit(db),
        files: Object.entries(out).map(([path, data]) => ({ path, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') })),
      };
      putJson('manifest.json', manifest);

      const zip = zipSync(out as Zippable, { level: 6 });
      const stamp = manifest.exportedAt.slice(0, 10);
      return reply
        .type('application/zip')
        .header('Content-Disposition', `attachment; filename="technician-export-${stamp}.zip"`)
        .send(Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength));
    });
  };
