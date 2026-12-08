import type { FastifyPluginAsync } from 'fastify';
import type { IoPoint } from '@technician/api-contract';
import { ioCsv, ioListFor } from '../io.js';
import { getVersionSummary } from '../repo.js';
import type { AppDeps } from '../app.js';

/** I/O list (F9) of a program version, derived from its hardware configuration and tags. */
export const ioRoutes =
  ({ db, versions }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    app.get<{ Params: { vid: string } }>('/api/versions/:vid/io', async (req): Promise<IoPoint[]> => ioListFor(await versions.get(req.params.vid)));

    app.get<{ Params: { vid: string } }>('/api/versions/:vid/io.csv', async (req, reply) => {
      const v = await getVersionSummary(db, req.params.vid);
      const csv = ioCsv(ioListFor(await versions.get(v.id)));
      return reply
        .type('text/csv; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="io-list-v${v.seq}.csv"`)
        .send(csv);
    });
  };
