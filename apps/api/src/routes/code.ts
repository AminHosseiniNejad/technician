import type { FastifyPluginAsync } from 'fastify';
import type { BlockSummary, XrefLocation } from '@technician/api-contract';
import { callTree, diffBlock, diffVersions, search } from '@technician/xref';
import { badRequest, notFound } from '../errors.js';
import type { AppDeps } from '../app.js';

type P = { Params: { vid: string } };

/** Read-only views of one program version: blocks, tags, hardware, search, cross-reference, call tree, diff. */
export const codeRoutes =
  ({ versions }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    // Program versions never change, so clients may cache these for the session.
    app.addHook('onSend', async (req, reply, payload) => {
      if (/^\/api\/versions\/[^/]+\/./.test(req.url) && reply.statusCode === 200) reply.header('Cache-Control', 'private, max-age=3600');
      return payload;
    });

    app.get<P>('/api/versions/:vid/blocks', async (req): Promise<BlockSummary[]> => {
      const { model } = await versions.get(req.params.vid);
      return model.blocks.map((b) => ({
        id: b.id,
        kind: b.kind,
        number: b.number,
        name: b.name,
        title: b.title,
        language: b.language,
        protected: b.protected,
        safety: b.safety,
        instanceOf: b.instanceOf,
        networks: b.networks.length,
        family: b.family,
      }));
    });

    app.get<{ Params: { vid: string; blockId: string } }>('/api/versions/:vid/blocks/:blockId', async (req) => {
      const { index } = await versions.get(req.params.vid);
      const b = index.blocksById.get(req.params.blockId);
      if (!b) throw notFound('Block');
      return b;
    });

    app.get<P>('/api/versions/:vid/tags', async (req) => (await versions.get(req.params.vid)).model.tags);

    /** v0.10: members of global data blocks with their cross-reference keys (the assistant's signal catalog). */
    app.get<P>('/api/versions/:vid/db-members', async (req) => {
      const { model } = await versions.get(req.params.vid);
      const out: { key: string; db: string; name: string; datatype: string; comment?: string }[] = [];
      for (const b of model.blocks) {
        if (b.kind !== 'DB' || b.instanceOf) continue;
        for (const s of b.interface) for (const m of s.members) out.push({ key: `db:${b.name}.${m.name}`, db: b.name, name: m.name, datatype: m.datatype, ...(m.comment ? { comment: m.comment } : {}) });
      }
      return out;
    });
    app.get<P>('/api/versions/:vid/hardware', async (req) => (await versions.get(req.params.vid)).model.hardware);
    app.get<P>('/api/versions/:vid/alarms', async (req) => (await versions.get(req.params.vid)).model.alarms);

    app.get<P & { Querystring: { q?: string; limit?: string } }>('/api/versions/:vid/search', async (req) => {
      const { index } = await versions.get(req.params.vid);
      const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
      return search(index, req.query.q ?? '', limit);
    });

    app.get<P & { Querystring: { key?: string } }>('/api/versions/:vid/xref', async (req) => {
      if (!req.query.key) throw badRequest('key is required');
      const { index } = await versions.get(req.params.vid);
      const r = index.xref(req.query.key);
      if (!r) throw notFound('Cross-reference target');
      return r;
    });

    app.get<P & { Querystring: { raw?: string; blockId?: string } }>('/api/versions/:vid/xref/resolve', async (req) => {
      if (!req.query.raw) throw badRequest('raw is required');
      const { index } = await versions.get(req.params.vid);
      const t = index.resolve(req.query.raw, req.query.blockId ?? '');
      if (!t) throw notFound('Operand');
      return t;
    });

    app.get<P>('/api/versions/:vid/calltree', async (req) => callTree((await versions.get(req.params.vid)).index));

    app.get<P>('/api/versions/:vid/unresolved', async (req): Promise<XrefLocation[]> => (await versions.get(req.params.vid)).index.unresolved);

    app.get<{ Params: { vid: string; other: string } }>('/api/versions/:vid/diff/:other', async (req) => {
      const [a, b] = await Promise.all([versions.get(req.params.vid), versions.get(req.params.other)]);
      return diffVersions(a.model, b.model);
    });

    app.get<{ Params: { vid: string; other: string; blockId: string } }>('/api/versions/:vid/diff/:other/blocks/:blockId', async (req) => {
      const [a, b] = await Promise.all([versions.get(req.params.vid), versions.get(req.params.other)]);
      const d = diffBlock(a.model, b.model, req.params.blockId);
      if (!d) throw notFound('Block');
      return d;
    });
  };
