import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import type { MachineInput } from '@technician/api-contract';
import { requireAdmin } from '../auth.js';
import { badRequest } from '../errors.js';
import { getMachine, listMachines } from '../repo.js';
import { qrLabelSvg } from '../qr.js';
import type { AppDeps } from '../app.js';

const FIELDS = ['name', 'site', 'line', 'serial', 'description'] as const;

function clean(body: Partial<MachineInput> | undefined, requireName: boolean): Partial<MachineInput> {
  const out: Partial<MachineInput> = {};
  for (const f of FIELDS) {
    const v = body?.[f];
    if (v === undefined) continue;
    if (v !== null && typeof v !== 'string') throw badRequest(`${f} must be text`);
    const t = (v ?? '').trim();
    if (t.length > (f === 'description' ? 4000 : 200)) throw badRequest(`${f} is too long`);
    out[f] = t;
  }
  if (requireName && !out.name) throw badRequest('name is required');
  if (out.name === '') throw badRequest('name cannot be empty');
  return out;
}

/** 12 base32 characters: unguessable enough not to be enumerable, short enough for a QR. */
const newSlug = () => randomBytes(8).toString('base64url').replace(/[-_]/g, '').slice(0, 12).toLowerCase();

export const machineRoutes =
  ({ db, config }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    app.get<{ Querystring: { q?: string } }>('/api/machines', async (req) => listMachines(db, req.query.q?.trim() || undefined));

    app.post<{ Body: MachineInput }>('/api/machines', async (req, reply) => {
      requireAdmin(req);
      const m = clean(req.body, true);
      const id = randomUUID();
      await db.query('INSERT INTO machines (id, public_slug, name, site, line, serial, description) VALUES ($1,$2,$3,$4,$5,$6,$7)', [
        id,
        newSlug(),
        m.name,
        m.site || null,
        m.line || null,
        m.serial || null,
        m.description || null,
      ]);
      return reply.status(201).send(await getMachine(db, id));
    });

    app.get<{ Params: { id: string } }>('/api/machines/:id', async (req) => getMachine(db, req.params.id));

    app.patch<{ Params: { id: string }; Body: Partial<MachineInput> }>('/api/machines/:id', async (req) => {
      requireAdmin(req);
      await getMachine(db, req.params.id);
      const m = clean(req.body, false);
      const sets: string[] = [];
      const params: unknown[] = [];
      for (const f of FIELDS) {
        if (m[f] === undefined) continue;
        params.push(m[f] || null);
        sets.push(`${f} = $${params.length}`);
      }
      if (sets.length) {
        params.push(req.params.id);
        await db.query(`UPDATE machines SET ${sets.join(', ')} WHERE id = $${params.length}`, params);
      }
      return getMachine(db, req.params.id);
    });

    app.delete<{ Params: { id: string } }>('/api/machines/:id', async (req, reply) => {
      requireAdmin(req);
      await getMachine(db, req.params.id);
      await db.query('DELETE FROM machines WHERE id = $1', [req.params.id]);
      return reply.status(204).send();
    });

    app.get<{ Params: { id: string } }>('/api/machines/:id/qr.svg', async (req, reply) => {
      const m = await getMachine(db, req.params.id);
      const svg = await qrLabelSvg(`${config.publicBaseUrl}/m/${m.publicSlug}`, m.name, [m.site, m.line, m.serial].filter(Boolean).join(' · '));
      return reply.type('image/svg+xml').header('Cache-Control', 'private, max-age=300').send(svg);
    });
  };
