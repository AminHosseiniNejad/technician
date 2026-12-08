import type { MachineCompliance } from '@technician/api-contract';
import type { Db } from './db.js';
import { badRequest, notFound } from './errors.js';
import { isUuid } from './repo.js';

/** Nameplate / declaration-of-conformity data per machine (machines.compliance, JSONB). */

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function text(v: unknown, field: string, max: number): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw badRequest(`${field} must be text`);
  const t = v.trim();
  if (t.length > max) throw badRequest(`${field}: max ${max} characters`);
  return t || undefined;
}

function list(v: unknown, field: string): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 50) throw badRequest(`${field} must be a list (max 50)`);
  return v.map((x, i) => text(x, `${field}[${i}]`, 300)).filter((x): x is string => !!x);
}

/** Validate a PUT body. Unknown fields are dropped; empty strings clear a field. */
export function cleanCompliance(b: unknown): MachineCompliance {
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw badRequest('body expected');
  const c = b as Record<string, unknown>;
  const out: MachineCompliance = {};
  const set = <K extends keyof MachineCompliance>(k: K, v: MachineCompliance[K] | undefined) => {
    if (v !== undefined) out[k] = v;
  };
  set('manufacturer', text(c.manufacturer, 'manufacturer', 200));
  set('manufacturerAddress', text(c.manufacturerAddress, 'manufacturerAddress', 500));
  set('model', text(c.model, 'model', 200));
  if (c.yearOfConstruction !== undefined && c.yearOfConstruction !== null && c.yearOfConstruction !== '') {
    const y = c.yearOfConstruction;
    if (typeof y !== 'number' || !Number.isInteger(y) || y < 1900 || y > 2100) throw badRequest('yearOfConstruction must be a year');
    out.yearOfConstruction = y;
  }
  const email = text(c.contactEmail, 'contactEmail', 200);
  if (email && !EMAIL.test(email)) throw badRequest('contactEmail is not an e-mail address');
  set('contactEmail', email);
  set('contactPhone', text(c.contactPhone, 'contactPhone', 50));
  for (const k of ['ceMarked', 'publicSbom'] as const) {
    const v = c[k];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'boolean') throw badRequest(`${k} must be true or false`);
    out[k] = v;
  }
  if (c.doc !== undefined && c.doc !== null) {
    if (typeof c.doc !== 'object' || Array.isArray(c.doc)) throw badRequest('doc must be an object');
    const d = c.doc as Record<string, unknown>;
    const doc: NonNullable<MachineCompliance['doc']> = { directives: list(d.directives, 'doc.directives'), standards: list(d.standards, 'doc.standards') };
    const place = text(d.place, 'doc.place', 200);
    if (place) doc.place = place;
    const date = text(d.date, 'doc.date', 10);
    if (date) {
      if (!ISO_DATE.test(date) || Number.isNaN(Date.parse(date))) throw badRequest('doc.date must be an ISO date (YYYY-MM-DD)');
      doc.date = date;
    }
    const role = text(d.signatoryRole, 'doc.signatoryRole', 200);
    if (role) doc.signatoryRole = role;
    out.doc = doc;
  }
  return out;
}

export async function getCompliance(db: Db, machineId: string): Promise<MachineCompliance> {
  if (!isUuid(machineId)) throw notFound('Machine');
  const { rows } = await db.query<{ compliance: unknown }>('SELECT compliance FROM machines WHERE id = $1', [machineId]);
  if (!rows[0]) throw notFound('Machine');
  const c = rows[0].compliance;
  return ((typeof c === 'string' ? JSON.parse(c) : c) ?? {}) as MachineCompliance;
}

export async function setCompliance(db: Db, machineId: string, c: MachineCompliance): Promise<void> {
  await db.query('UPDATE machines SET compliance = $1::jsonb WHERE id = $2', [JSON.stringify(c), machineId]);
}
