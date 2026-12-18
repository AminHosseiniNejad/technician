import type { FastifyPluginAsync } from 'fastify';
import type { LoopCheck, LoopCheckInput, LoopPointInput, LoopPointResult } from '@technician/api-contract';
import { requireUser } from '../auth.js';
import { notFound } from '../errors.js';
import { XLSX_TYPE, xlsxSheet } from '../xlsx.js';
import { addPhoto, completeLoopCheck, createLoopCheck, getLoopCheck, listLoopChecks, pointHistory, PROTOCOL_HEADER, protocolCsv, protocolTable, recordPoint, type LoopPhotoRow } from '../loopCheck.js';
import { receivePhoto } from '../photoUpload.js';
import { getMachine, isUuid } from '../repo.js';
import type { AppDeps } from '../app.js';

/** Loop checks: every logged-in user (technician or admin) may run them. */
export const loopCheckRoutes =
  ({ db, files, versions }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    app.get<{ Params: { id: string } }>('/api/machines/:id/loop-checks', async (req): Promise<LoopCheck[]> => {
      const m = await getMachine(db, req.params.id);
      return listLoopChecks(db, m.id);
    });

    app.post<{ Params: { id: string }; Body: LoopCheckInput }>('/api/machines/:id/loop-checks', async (req, reply) => {
      const user = requireUser(req);
      const m = await getMachine(db, req.params.id);
      const id = await createLoopCheck(db, versions, user, m.id, req.body);
      return reply.status(201).send(await getLoopCheck(db, id));
    });

    app.get<{ Params: { id: string } }>('/api/loop-checks/:id', async (req): Promise<LoopCheck> => getLoopCheck(db, req.params.id));

    app.put<{ Params: { id: string; key: string }; Body: LoopPointInput }>('/api/loop-checks/:id/points/:key', async (req): Promise<LoopCheck> => {
      const user = requireUser(req);
      await recordPoint(db, versions, user, req.params.id, req.params.key, req.body);
      return getLoopCheck(db, req.params.id);
    });

    /** Every recorded result of one point, oldest first (not in the frozen contract; for the history view). */
    app.get<{ Params: { id: string; key: string } }>('/api/loop-checks/:id/points/:key/history', async (req): Promise<LoopPointResult[]> =>
      pointHistory(db, req.params.id, req.params.key),
    );

    app.post<{ Params: { id: string; key: string } }>('/api/loop-checks/:id/points/:key/photos', async (req, reply) => {
      const user = requireUser(req);
      // Check the point before reading the upload.
      await getLoopCheck(db, req.params.id);
      const photo = await receivePhoto(req, files);
      const id = await addPhoto(db, versions, user, req.params.id, req.params.key, photo);
      return reply.status(201).send({ id });
    });

    app.get<{ Params: { photoId: string } }>('/api/loop-checks/photos/:photoId', async (req, reply) => {
      if (!isUuid(req.params.photoId)) throw notFound('Photo');
      const { rows } = await db.query<LoopPhotoRow>('SELECT * FROM loop_check_photos WHERE id = $1', [req.params.photoId]);
      const p = rows[0];
      if (!p) throw notFound('Photo');
      return reply
        .type(p.content_type)
        .header('Content-Disposition', `inline; filename="${p.file_name.replace(/[^\x20-\x7e]|["\\]/g, '_')}"`)
        .header('Content-Security-Policy', "default-src 'none'; sandbox")
        .header('Cache-Control', 'private, max-age=86400, immutable')
        .send(await files.get(p.sha256));
    });

    app.post<{ Params: { id: string } }>('/api/loop-checks/:id/complete', async (req): Promise<LoopCheck> => {
      const user = requireUser(req);
      await completeLoopCheck(db, files, versions, user, req.params.id);
      return getLoopCheck(db, req.params.id);
    });

    app.get<{ Params: { id: string } }>('/api/loop-checks/:id/protocol.csv', async (req, reply) => {
      const lc = await getLoopCheck(db, req.params.id);
      return reply
        .type('text/csv; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="loop-check-${lc.createdAt.slice(0, 10)}.csv"`)
        .send(await protocolCsv(versions, lc));
    });

    app.get<{ Params: { id: string } }>('/api/loop-checks/:id/protocol.xlsx', async (req, reply) => {
      const lc = await getLoopCheck(db, req.params.id);
      const book = xlsxSheet('Loop check', PROTOCOL_HEADER, await protocolTable(versions, lc));
      return reply.type(XLSX_TYPE).header('Content-Disposition', `attachment; filename="loop-check-${lc.createdAt.slice(0, 10)}.xlsx"`).send(book);
    });
  };
