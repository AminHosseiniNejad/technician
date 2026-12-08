import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import type { MachineInput } from '@technician/api-contract';
import { requireAdmin } from '../auth.js';
import { audit } from '../audit.js';
import { badRequest, HttpError } from '../errors.js';
import { getMachine, listMachines } from '../repo.js';
import { qrLabelSvg } from '../qr.js';
import type { AppDeps } from '../app.js';

const FIELDS = ['name', 'site', 'line', 'serial', 'description'] as const;

export function cleanMachine(body: Partial<MachineInput> | undefined, requireName: boolean): Partial<MachineInput> {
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
export const newSlug = () => randomBytes(8).toString('base64url').replace(/[-_]/g, '').slice(0, 12).toLowerCase();

export const machineRoutes =
  ({ db, config }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    app.get<{ Querystring: { q?: string } }>('/api/machines', async (req) => listMachines(db, req.query.q?.trim() || undefined));

    app.post<{ Body: MachineInput }>('/api/machines', async (req, reply) => {
      const user = requireAdmin(req);
      const m = cleanMachine(req.body, true);
      const id = randomUUID();
      await db.transaction(async (tx) => {
        await tx.query('INSERT INTO machines (id, public_slug, name, site, line, serial, description) VALUES ($1,$2,$3,$4,$5,$6,$7)', [
          id,
          newSlug(),
          m.name,
          m.site || null,
          m.line || null,
          m.serial || null,
          m.description || null,
        ]);
        await audit(tx, user, 'machine.create', 'machine', id, `Created machine "${m.name}"`, { ...m });
      });
      return reply.status(201).send(await getMachine(db, id));
    });

    app.get<{ Params: { id: string } }>('/api/machines/:id', async (req) => getMachine(db, req.params.id));

    app.patch<{ Params: { id: string }; Body: Partial<MachineInput> }>('/api/machines/:id', async (req) => {
      const user = requireAdmin(req);
      const before = await getMachine(db, req.params.id);
      const m = cleanMachine(req.body, false);
      const sets: string[] = [];
      const params: unknown[] = [];
      for (const f of FIELDS) {
        if (m[f] === undefined) continue;
        params.push(m[f] || null);
        sets.push(`${f} = $${params.length}`);
      }
      if (sets.length) {
        params.push(req.params.id);
        await db.transaction(async (tx) => {
          await tx.query(`UPDATE machines SET ${sets.join(', ')} WHERE id = $${params.length}`, params);
          await audit(tx, user, 'machine.update', 'machine', before.id, `Updated machine "${before.name}": ${Object.keys(m).join(', ')}`, { changes: m });
        });
      }
      return getMachine(db, req.params.id);
    });

    app.delete<{ Params: { id: string } }>('/api/machines/:id', async (req, reply) => {
      const user = requireAdmin(req);
      const m = await getMachine(db, req.params.id);
      // Logbook entries are never deleted, so neither is a machine that has some.
      const { rows } = await db.query('SELECT 1 FROM logbook_entries WHERE machine_id = $1 LIMIT 1', [m.id]);
      if (rows.length) throw new HttpError(409, 'conflict', 'This machine has logbook entries and cannot be deleted');
      await db.transaction(async (tx) => {
        await tx.query('DELETE FROM machines WHERE id = $1', [m.id]);
        await audit(tx, user, 'machine.delete', 'machine', m.id, `Deleted machine "${m.name}"`, { name: m.name, serial: m.serial ?? null });
      });
      return reply.status(204).send();
    });

    app.get<{ Params: { id: string } }>('/api/machines/:id/qr.svg', async (req, reply) => {
      const m = await getMachine(db, req.params.id);
      const svg = await qrLabelSvg(`${config.publicBaseUrl}/m/${m.publicSlug}`, m.name, [m.site, m.line, m.serial].filter(Boolean).join(' · '));
      return reply.type('image/svg+xml').header('Cache-Control', 'private, max-age=300').send(svg);
    });
  };
