import type { FastifyPluginAsync } from 'fastify';
import type { AuditEvent, AuditVerification } from '@technician/api-contract';
import { requireAdmin } from '../auth.js';
import { listAudit, verifyAudit } from '../audit.js';
import { badRequest } from '../errors.js';
import type { AppDeps } from '../app.js';

export const auditRoutes =
  ({ db }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    app.get<{ Querystring: { limit?: string; before?: string } }>('/api/audit', async (req): Promise<AuditEvent[]> => {
      requireAdmin(req);
      const limit = Math.min(Math.max(Number(req.query.limit) || 200, 1), 1000);
      let before: number | undefined;
      if (req.query.before) {
        before = Number(req.query.before);
        if (!Number.isInteger(before)) throw badRequest('before must be a sequence number');
      }
      return listAudit(db, limit, before);
    });

    app.get('/api/audit/verify', async (req): Promise<AuditVerification> => {
      requireAdmin(req);
      return verifyAudit(db);
    });
  };
