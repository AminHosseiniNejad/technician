import type { FastifyPluginAsync } from 'fastify';
import type { LicenceInstallInput, LicenceSeatsInput, LicenceStatus } from '@tagzon/api-contract';
import { requireAdmin, requireUser } from '../auth.js';
import { audit } from '../audit.js';
import { badRequest } from '../errors.js';
import type { AppDeps } from '../app.js';

const MAX_FILE = 64 * 1024;

/** v0.18 licence status, installing and removing a licence file, and the covered machines; see licence.ts in the contract. */
export const licenceRoutes =
  ({ db, licensing }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    app.get('/api/licence', async (req): Promise<LicenceStatus> => {
      requireUser(req);
      return licensing.status();
    });

    app.put<{ Body: LicenceInstallInput }>('/api/licence', async (req): Promise<LicenceStatus> => {
      const user = requireAdmin(req);
      const text = typeof req.body?.file === 'string' ? req.body.file.trim() : '';
      if (!text) throw badRequest('file: the licence file text is required');
      if (text.length > MAX_FILE) throw badRequest('This is not a licence file (too large)');
      let p;
      try {
        p = await licensing.install(text, user.displayName);
      } catch (e) {
        throw badRequest((e as Error).message);
      }
      const s = await licensing.status();
      await audit(db, user, 'licence.install', 'licence', p.id, `Installed licence ${p.id} (${p.type}) for ${p.customer}: ${p.machines ?? 'all'} machines, ${p.features.join(', ') || 'core only'}${p.expiresAt ? `, until ${p.expiresAt.slice(0, 10)}` : ''}`, {
        licence: p,
        covered: s.machines.covered,
      });
      return s;
    });

    app.delete('/api/licence', async (req): Promise<LicenceStatus> => {
      const user = requireAdmin(req);
      const before = (await licensing.status()).licence;
      await licensing.remove();
      await audit(db, user, 'licence.remove', 'licence', before?.id ?? 'none', `Removed licence ${before?.id ?? '(none)'}; back to the free tier`, { licence: before ?? null });
      return licensing.status();
    });

    app.put<{ Body: LicenceSeatsInput }>('/api/licence/seats', async (req): Promise<LicenceStatus> => {
      const user = requireAdmin(req);
      const ids = req.body?.machineIds;
      if (!Array.isArray(ids) || ids.some((x) => typeof x !== 'string')) throw badRequest('machineIds: a list of machine ids expected');
      await licensing.setSeats(ids);
      const s = await licensing.status();
      await audit(db, user, 'licence.seats', 'licence', s.licence?.id ?? 'free', `Licence covers ${s.machines.covered.length} machine(s)`, { covered: s.machines.covered });
      return s;
    });
  };
