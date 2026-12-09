import type { FastifyPluginAsync } from 'fastify';
import type { AlarmCard, Cone, NetworkText, TagCard } from '@technician/api-contract';
import { alarmCards, cone, networkText, tagCard } from '@technician/analysis';
import { latestDatasetId, loadRecords, logbookCountForKey, toHmiInputs } from '../alarmStore.js';
import { badRequest, notFound } from '../errors.js';
import type { AppDeps } from '../app.js';

type P = { Params: { vid: string } };

/** R2 program analysis of one version: code to text, condition cone, tag and alarm cards. Read-only. */
export const analysisRoutes =
  ({ db, versions, alarmResults }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    /** HMI alarm definitions and occurrence counts from the machine's latest alarm dataset, if any. */
    async function alarmContext(machineId: string) {
      const id = await latestDatasetId(db, machineId);
      if (!id) return { hmi: [], counts: undefined };
      const [{ hmiAlarms }, loaded] = await Promise.all([loadRecords(db, id, ['hmi-alarms']), alarmResults.get(id)]);
      return { hmi: toHmiInputs(hmiAlarms), counts: loaded?.counts };
    }

    // Code to text and cones depend only on the (immutable) version: cacheable for the session.
    app.get<{ Params: { vid: string; blockId: string } }>('/api/versions/:vid/blocks/:blockId/text', async (req, reply): Promise<NetworkText[]> => {
      const { model, index } = await versions.get(req.params.vid);
      const block = index.blocksById.get(req.params.blockId);
      if (!block) throw notFound('Block');
      reply.header('Cache-Control', 'private, max-age=3600');
      return networkText(model, block, index);
    });

    app.get<P & { Querystring: { key?: string; depth?: string } }>('/api/versions/:vid/cone', async (req, reply): Promise<Cone> => {
      const key = req.query.key?.trim();
      if (!key) throw badRequest('key is required');
      const depth = Math.min(Math.max(Number(req.query.depth) || 4, 1), 10);
      const { model } = await versions.get(req.params.vid);
      reply.header('Cache-Control', 'private, max-age=3600');
      return cone(model, key, depth);
    });

    app.get<P & { Querystring: { key?: string } }>('/api/versions/:vid/tag-card', async (req): Promise<TagCard> => {
      const key = req.query.key?.trim();
      if (!key) throw badRequest('key is required');
      const v = await versions.get(req.params.vid);
      const [count, ctx] = await Promise.all([logbookCountForKey(db, v.machineId, key), alarmContext(v.machineId)]);
      return tagCard(v.model, key, count, ctx.hmi);
    });

    app.get<P>('/api/versions/:vid/alarm-cards', async (req): Promise<AlarmCard[]> => {
      const v = await versions.get(req.params.vid);
      const ctx = await alarmContext(v.machineId);
      return alarmCards(v.model, ctx.hmi, ctx.counts);
    });
  };
