import type { FastifyPluginAsync } from 'fastify';
import type { AdvisoryReview, FeedStatus, InstalledBase } from '@technician/api-contract';
import { requireAdmin } from '../auth.js';
import { audit } from '../audit.js';
import { getCompliance } from '../compliance.js';
import { badRequest, HttpError, notFound } from '../errors.js';
import { getMachine } from '../repo.js';
import { readMultipart } from '../upload.js';
import { currentFeedRow, loadFeed, parseBundle, verifyBundle } from '../lifecycle/feed.js';
import { compareVersions } from '../lifecycle/csaf.js';
import { cycloneDx, installedBase } from '../lifecycle/installed.js';
import { digestHtml, lifecycleDigest, type LifecycleDigest } from '../lifecycle/digest.js';
import { getBranding } from './branding.js';
import type { AppDeps } from '../app.js';

const REVIEW_STATES: AdvisoryReview['state'][] = ['not-applicable', 'mitigated', 'accepted', 'fixed'];

/** Feed versions are compared as strings (contract); "2026-12-08.10" vs ".9" is decided numerically per part. */
const newer = (a: string, b: string) => {
  const num = /^[\d.\-]+$/;
  if (num.test(a) && num.test(b)) return compareVersions(a.split(/[.-]/).map(Number), b.split(/[.-]/).map(Number)) > 0;
  return a > b;
};

/** Lifecycle watch (F12): built-in catalogue + signed feed bundles, matched offline. */
export const lifecycleRoutes =
  ({ db, versions, config }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    app.get('/api/lifecycle', async (): Promise<InstalledBase> => installedBase(db, versions));

    app.get<{ Params: { id: string } }>('/api/machines/:id/lifecycle', async (req): Promise<InstalledBase> => {
      const m = await getMachine(db, req.params.id);
      return installedBase(db, versions, m.id);
    });

    app.get('/api/lifecycle/feed', async (): Promise<FeedStatus> => (await loadFeed(db)).status);

    /** F12 weekly digest (?days=7, 1-92): JSON, or ?format=html for a printable page. */
    app.get<{ Querystring: { days?: string; format?: string } }>('/api/lifecycle/digest', async (req, reply): Promise<LifecycleDigest | string> => {
      const g = await lifecycleDigest(db, versions, Number(req.query.days ?? 7) || 7);
      if (req.query.format !== 'html') return g;
      const name = (await getBranding(db)).companyName;
      reply.header('content-type', 'text/html; charset=utf-8').header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'");
      return digestHtml(g, name || 'Technician');
    });

    app.post('/api/lifecycle/feed', async (req, reply): Promise<FeedStatus> => {
      const user = requireAdmin(req);
      const { files, fields } = await readMultipart(req);
      const bundleFile = files.find((f) => f.fieldname === 'bundle');
      const bundleBytes = bundleFile ? bundleFile.data : fields.bundle !== undefined ? Buffer.from(fields.bundle, 'utf8') : undefined;
      const sigFile = files.find((f) => f.fieldname === 'signature');
      const signature = sigFile ? sigFile.data.toString('utf8') : fields.signature;
      if (!bundleBytes || !signature) throw badRequest('"bundle" and "signature" are required');
      if (!config.feedKeys.length) throw badRequest('No feed keys configured (TECHNICIAN_FEED_KEYS)');
      const keyId = verifyBundle(bundleBytes, signature, config.feedKeys);
      if (!keyId) {
        await audit(db, user, 'lifecycle.feed.refused', 'lifecycle-feed', null, 'Refused a feed bundle: signature does not verify against a configured key');
        throw badRequest('The signature does not verify against any configured feed key');
      }
      const text = bundleBytes.toString('utf8');
      const { bundle, catalogue } = parseBundle(text);
      const current = await currentFeedRow(db);
      if (current && !newer(bundle.version, current.version)) {
        throw new HttpError(409, 'conflict', `Bundle version ${bundle.version} is not newer than the current ${current.version}`);
      }
      await db.transaction(async (tx) => {
        await tx.query(
          `INSERT INTO lifecycle_feeds (version, created_at, uploaded_by, key_id, bundle_text, signature, records, advisories) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [bundle.version, bundle.createdAt, user.id, keyId, text, signature.trim(), catalogue.length, bundle.advisories.length],
        );
        await audit(tx, user, 'lifecycle.feed.upload', 'lifecycle-feed', bundle.version, `Accepted feed bundle ${bundle.version} (${catalogue.length} records, ${bundle.advisories.length} advisories)`, {
          version: bundle.version,
          keyId,
          records: catalogue.length,
          advisories: bundle.advisories.length,
        });
      });
      return reply.status(201).send((await loadFeed(db)).status);
    });

    app.put<{ Params: { id: string; advisoryId: string }; Body: { state?: string; note?: string } }>(
      '/api/machines/:id/advisories/:advisoryId/review',
      async (req): Promise<AdvisoryReview> => {
        const user = requireAdmin(req);
        const m = await getMachine(db, req.params.id);
        const advisoryId = req.params.advisoryId.trim();
        if (!advisoryId || advisoryId.length > 100) throw notFound('Advisory');
        const state = req.body?.state as AdvisoryReview['state'];
        if (!REVIEW_STATES.includes(state)) throw badRequest(`state must be one of ${REVIEW_STATES.join(', ')}`);
        const note = req.body?.note ?? '';
        if (typeof note !== 'string' || note.length > 4000) throw badRequest('note: text, max 4000 characters');
        const at = new Date().toISOString();
        await db.transaction(async (tx) => {
          await tx.query(
            `INSERT INTO advisory_reviews (machine_id, advisory_id, state, note, by_name, at) VALUES ($1,$2,$3,$4,$5,$6)
             ON CONFLICT (machine_id, advisory_id) DO UPDATE SET state = $3, note = $4, by_name = $5, at = $6`,
            [m.id, advisoryId, state, note, user.displayName, at],
          );
          await audit(tx, user, 'advisory.review', 'machine', m.id, `Reviewed advisory ${advisoryId} for "${m.name}": ${state}`, { advisoryId, state, note });
        });
        return { state, note, byName: user.displayName, at };
      },
    );

    app.get<{ Params: { id: string } }>('/api/machines/:id/sbom', async (req, reply) => {
      const m = await getMachine(db, req.params.id);
      const c = await getCompliance(db, m.id);
      const hardware = m.latestVersion ? (await versions.get(m.latestVersion.id)).model.hardware : [];
      const bom = cycloneDx({ id: m.id, name: m.name, serial: m.serial, manufacturer: c.manufacturer, model: c.model }, hardware, {
        appVersion: config.version,
        versionId: m.latestVersion?.id,
      });
      return reply.type('application/vnd.cyclonedx+json').header('Content-Disposition', `attachment; filename="sbom-${m.publicSlug}.cdx.json"`).send(JSON.stringify(bom, null, 2));
    });
  };
