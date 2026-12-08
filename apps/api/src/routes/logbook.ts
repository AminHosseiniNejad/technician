import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import type { EntryInput, EntryPhoto, LogbookLinkCounts, SaveEntryResponse } from '@technician/api-contract';
import { requireUser } from '../auth.js';
import { audit } from '../audit.js';
import { linkBlockId } from '../changedSince.js';
import { HttpError, notFound } from '../errors.js';
import { receivePhoto } from '../photoUpload.js';
import { getEntry, listEntries, listRevisions, saveEntry, toPhoto, type PhotoRow } from '../logbook.js';
import { getMachine, isUuid } from '../repo.js';
import type { AppDeps } from '../app.js';

type ListQuery = { type?: string; status?: string; q?: string; linked?: string; limit?: string; before?: string };

/** Machine logbook: every logged-in user (technician or admin) may write. Entries are never deleted. */
export const logbookRoutes =
  ({ db, files, changed }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    app.get<{ Params: { id: string }; Querystring: ListQuery }>('/api/machines/:id/logbook', async (req) => {
      await getMachine(db, req.params.id);
      const q = req.query;
      return listEntries(db, changed, {
        machineId: req.params.id,
        type: q.type || undefined,
        status: q.status || undefined,
        q: q.q?.trim() || undefined,
        linked: q.linked || undefined,
        before: q.before || undefined,
        limit: Number(q.limit) || 100,
      });
    });

    /** Shift view: open entries of all machines. */
    app.get<{ Querystring: { limit?: string } }>('/api/logbook/open', async (req) =>
      listEntries(db, changed, { status: 'open', limit: Number(req.query.limit) || 200 }),
    );

    app.get<{ Params: { id: string } }>('/api/logbook/entries/:id', async (req) => getEntry(db, changed, req.params.id));

    app.get<{ Params: { id: string } }>('/api/logbook/entries/:id/revisions', async (req) => listRevisions(db, req.params.id));

    app.put<{ Params: { id: string }; Body: EntryInput }>('/api/logbook/entries/:id', async (req, reply): Promise<SaveEntryResponse> => {
      const user = requireUser(req);
      const id = req.params.id.toLowerCase();
      const result = await db.transaction(async (tx) => {
        const r = await saveEntry(tx, user, id, req.body);
        if (r.outcome !== 'unchanged') {
          const verb = r.outcome === 'created' ? 'Created' : 'Updated';
          await audit(tx, user, 'logbook.save', 'logbook-entry', id, `${verb} logbook entry "${r.title}" (revision ${r.revision})${r.conflict ? ' [parallel edit]' : ''}`, {
            machineId: r.machineId,
            revision: r.revision,
            conflict: r.conflict,
          });
        }
        return r;
      });
      const entry = await getEntry(db, changed, id);
      reply.status(result.outcome === 'created' ? 201 : 200);
      return result.conflict ? { ...entry, conflict: true } : entry;
    });

    app.post<{ Params: { id: string } }>('/api/logbook/entries/:id/photos', async (req, reply): Promise<EntryPhoto> => {
      const user = requireUser(req);
      const entry = await getEntry(db, changed, req.params.id);
      const { sha256, fileName, contentType: type, bytes } = await receivePhoto(req, files);
      const id = randomUUID();
      const row = await db.transaction(async (tx) => {
        const { rows } = await tx.query<PhotoRow>(
          `INSERT INTO logbook_photos (id, entry_id, sha256, file_name, content_type, bytes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
          [id, entry.id, sha256, fileName, type, bytes, user.id],
        );
        await audit(tx, user, 'logbook.photo', 'logbook-entry', entry.id, `Added photo ${fileName} to "${entry.title}"`, { photoId: id, sha256, bytes });
        return rows[0]!;
      });
      return reply.status(201).send(toPhoto(row));
    });

    app.get<{ Params: { photoId: string } }>('/api/logbook/photos/:photoId', async (req, reply) => {
      if (!isUuid(req.params.photoId)) throw notFound('Photo');
      const { rows } = await db.query<PhotoRow>('SELECT * FROM logbook_photos WHERE id = $1', [req.params.photoId]);
      const p = rows[0];
      if (!p) throw notFound('Photo');
      return reply
        .type(p.content_type)
        .header('Content-Disposition', `inline; filename="${p.file_name.replace(/[^\x20-\x7e]|["\\]/g, '_')}"`)
        .header('Content-Security-Policy', "default-src 'none'; sandbox")
        .header('Cache-Control', 'private, max-age=86400, immutable')
        .send(await files.get(p.sha256));
    });

    app.post<{ Params: { id: string } }>('/api/logbook/entries/:id/acknowledge', async (req) => {
      const user = requireUser(req);
      const entry = await getEntry(db, changed, req.params.id);
      if (entry.type !== 'handover') throw new HttpError(409, 'conflict', 'Only handover entries can be acknowledged');
      await db.transaction(async (tx) => {
        const { rows } = await tx.query('INSERT INTO handover_acks (entry_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING entry_id', [entry.id, user.id]);
        if (rows.length) await audit(tx, user, 'logbook.acknowledge', 'logbook-entry', entry.id, `Acknowledged handover "${entry.title}"`);
      });
      return getEntry(db, changed, entry.id);
    });

    /** Entries linked to each block (any version of the version's machine), for badges in the code viewer. */
    app.get<{ Params: { vid: string } }>('/api/versions/:vid/logbook-links', async (req): Promise<LogbookLinkCounts> => {
      if (!isUuid(req.params.vid)) throw notFound('Version');
      const v = await db.query<{ machine_id: string }>('SELECT machine_id FROM program_versions WHERE id = $1', [req.params.vid]);
      if (!v.rows[0]) throw notFound('Version');
      const { rows } = await db.query<{ links: unknown }>(
        `SELECT r.links FROM logbook_entries e JOIN logbook_revisions r ON r.entry_id = e.id AND r.revision = e.head_revision
         WHERE e.machine_id = $1 AND r.links <> '[]'::jsonb`,
        [v.rows[0].machine_id],
      );
      const counts: LogbookLinkCounts = {};
      for (const r of rows) {
        const links = (typeof r.links === 'string' ? JSON.parse(r.links) : r.links) as EntryInput['links'];
        const blocks = new Set((links ?? []).filter((l) => l.kind === 'block' || l.kind === 'network').map(linkBlockId));
        for (const b of blocks) counts[b] = (counts[b] ?? 0) + 1;
      }
      return counts;
    });
  };
