import { randomUUID } from 'node:crypto';
import type { AdvisoryReview, InstalledBase, InstalledItem, LifecycleStatus } from '@technician/api-contract';
import type { HardwareItem } from '@technician/program-model';
import type { Db } from '../db.js';
import type { VersionCache } from '../versionCache.js';
import { findRecord, LIFECYCLE_STATUSES } from './catalogue.js';
import { matchAdvisories } from './csaf.js';
import { loadFeed, type LoadedFeed } from './feed.js';

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : new Date(String(d)).toISOString());

/** Hardware items that are products (have an order number). Racks without one, DP masters etc. are left out. */
export const productItems = (hw: HardwareItem[]) => hw.filter((h) => !!h.orderNumber);

async function reviewsFor(db: Db, machineIds: string[]): Promise<Map<string, AdvisoryReview>> {
  const { rows } = await db.query<{ machine_id: string; advisory_id: string; state: AdvisoryReview['state']; note: string; by_name: string; at: unknown }>(
    'SELECT * FROM advisory_reviews WHERE machine_id = ANY($1::uuid[])',
    [machineIds],
  );
  return new Map(rows.map((r) => [`${r.machine_id}|${r.advisory_id}`, { state: r.state, note: r.note, byName: r.by_name, at: iso(r.at) }]));
}

/** Installed base over the latest program version of each machine (or one machine). */
export async function installedBase(db: Db, versions: VersionCache, machineId?: string): Promise<InstalledBase> {
  const feed = await loadFeed(db);
  const { rows } = await db.query<{ id: string; machine_id: string; machine_name: string }>(
    `SELECT DISTINCT ON (v.machine_id) v.id, v.machine_id, m.name AS machine_name
     FROM program_versions v JOIN machines m ON m.id = v.machine_id
     ${machineId ? 'WHERE v.machine_id = $1' : ''}
     ORDER BY v.machine_id, v.seq DESC`,
    machineId ? [machineId] : [],
  );
  const reviews = await reviewsFor(db, rows.map((r) => r.machine_id));
  const items: InstalledItem[] = [];
  for (const r of rows.sort((a, b) => a.machine_name.localeCompare(b.machine_name))) {
    const { model } = await versions.get(r.id);
    for (const h of productItems(model.hardware)) items.push(itemFor(h, r, feed, reviews));
  }
  const counts = Object.fromEntries(LIFECYCLE_STATUSES.map((s) => [s, 0])) as Record<LifecycleStatus, number>;
  for (const i of items) counts[i.status]++;
  const openAdvisories = items.filter((i) => i.advisories.some((a) => (a.match === 'affected' || a.match === 'possibly-affected') && !a.review)).length;
  return { items, counts, openAdvisories, feed: feed.status };
}

function itemFor(h: HardwareItem, v: { id: string; machine_id: string; machine_name: string }, feed: LoadedFeed, reviews: Map<string, AdvisoryReview>): InstalledItem {
  const record = findRecord(h.orderNumber, feed.records);
  const advisories = matchAdvisories({ orderNumber: h.orderNumber, firmware: h.firmware, name: h.name, type: h.type, family: record?.family }, feed.advisories).map((a) => {
    const review = reviews.get(`${v.machine_id}|${a.id}`);
    return review ? { ...a, review } : a;
  });
  const item: InstalledItem = {
    machineId: v.machine_id,
    machineName: v.machine_name,
    versionId: v.id,
    hardwareId: h.id,
    name: h.name,
    type: h.type,
    status: record?.status ?? 'unknown',
    advisories,
  };
  if (h.orderNumber) item.orderNumber = h.orderNumber;
  if (h.firmware) item.firmware = h.firmware;
  if (h.station) item.station = h.station;
  if (h.rack !== undefined) item.rack = h.rack;
  if (h.slot !== undefined) item.slot = h.slot;
  if (record) item.record = record;
  return item;
}

/**
 * CycloneDX 1.5 hardware SBOM: one "device" component per hardware item with an order number.
 * `publicView` leaves out every internal id (machine id, version id, hardware ids).
 */
export function cycloneDx(
  machine: { id: string; name: string; serial?: string; manufacturer?: string; model?: string },
  hardware: HardwareItem[],
  opts: { appVersion: string; versionId?: string; publicView?: boolean },
) {
  const prop = (name: string, value: unknown) => (value === undefined || value === null || value === '' ? [] : [{ name, value: String(value) }]);
  const components = productItems(hardware).map((h, i) => ({
    type: 'device',
    'bom-ref': opts.publicView ? `hw-${i + 1}` : `hw-${h.id}`,
    name: h.name,
    ...(h.firmware ? { version: h.firmware } : {}),
    ...(h.orderNumber?.startsWith('6E') ? { supplier: { name: 'Siemens' } } : {}),
    properties: [
      ...prop('technician:orderNumber', h.orderNumber),
      ...prop('technician:hardwareType', h.type),
      ...prop('technician:station', h.station),
      ...prop('technician:rack', h.rack),
      ...prop('technician:slot', h.slot),
      ...prop('technician:subslot', h.subslot),
    ],
  }));
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    serialNumber: `urn:uuid:${randomUUID()}`,
    version: 1,
    metadata: {
      timestamp: new Date().toISOString(),
      tools: { components: [{ type: 'application', name: 'Technician', version: opts.appVersion }] },
      component: {
        type: 'device',
        'bom-ref': 'machine',
        name: machine.name,
        ...(machine.manufacturer ? { supplier: { name: machine.manufacturer } } : {}),
        properties: [
          ...prop('technician:serial', machine.serial),
          ...prop('technician:model', machine.model),
          ...(opts.publicView ? [] : [...prop('technician:machineId', machine.id), ...prop('technician:versionId', opts.versionId)]),
        ],
      },
    },
    components,
  };
}
