import type { FastifyPluginAsync } from 'fastify';
import type { IoPoint } from '@technician/api-contract';
import { IO_CSV_HEADER, ioCsv, ioListFor, ioRows } from '../io.js';
import { XLSX_TYPE, xlsxSheet } from '../xlsx.js';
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

    // the same list as an Excel workbook: right columns whatever the PC's list separator
    app.get<{ Params: { vid: string } }>('/api/versions/:vid/io.xlsx', async (req, reply) => {
      const v = await getVersionSummary(db, req.params.vid);
      const book = xlsxSheet(`I/O list v${v.seq}`, IO_CSV_HEADER, ioRows(ioListFor(await versions.get(v.id))));
      return reply.type(XLSX_TYPE).header('Content-Disposition', `attachment; filename="io-list-v${v.seq}.xlsx"`).send(book);
    });
  };
