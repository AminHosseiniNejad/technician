import type { IoPoint } from '@technician/api-contract';
import { parseAddress, type HardwareItem, type Tag } from '@technician/program-model';
import type { LoadedVersion } from './versionCache.js';

/**
 * I/O list derived from a program version's hardware configuration and tags.
 *
 * Channels per hardware item with I/O addresses:
 * - digital: 8 channels per byte, channel = (byte - start) * 8 + bit, address %I<byte>.<bit>
 * - analog:  one channel per word (2 bytes), channel = (byte - start) / 2, address %IW<byte>
 * A module with several address ranges (e.g. DI/DQ mixed modules, F-modules with input and
 * output bytes) numbers its channels on across the ranges in the order the export lists them.
 *
 * Analog heuristic (the hardware export does not say it directly):
 * - the module name has a separate AI / AO / AQ token ("AI8x12Bit", "AI 4xI", "F-AI ..."), or
 * - the order number starts with a known Siemens analog family: 6ES7331, 6ES7332, 6ES7334,
 *   6ES7335 (S7-300), 6ES7134, 6ES7135 (ET 200SP), 6ES7531, 6ES7532 (S7-1500).
 * Safety (fail-safe) heuristic: name starts with "F-" or contains " F-", or the order number
 * starts with 6ES7326 (S7-300 F-SM), 6ES7136-6 (ET 200SP F-modules) or 6ES7226 (S7-1500 F-modules).
 * A point whose address is also covered by a fail-safe module is marked safety too.
 *
 * Tags with an %I / %Q address that no module covers become rows with noModule: true
 * (key "addr:<address>", since there is no station/rack/slot to key them by).
 */

const ANALOG_ORDER = ['6ES7331', '6ES7332', '6ES7334', '6ES7335', '6ES7134', '6ES7135', '6ES7531', '6ES7532'];
const SAFETY_ORDER = ['6ES7326', '6ES7136-6', '6ES7226'];

export function isAnalogModule(h: Pick<HardwareItem, 'name' | 'orderNumber' | 'comment'>): boolean {
  const on = h.orderNumber?.toUpperCase() ?? '';
  if (ANALOG_ORDER.some((p) => on.startsWith(p))) return true;
  return /(^|[\s_\-/])A[IOQ](?=[\s\d_x]|$)/i.test(h.name);
}

export function isSafetyModule(h: Pick<HardwareItem, 'name' | 'orderNumber'>): boolean {
  const on = h.orderNumber?.toUpperCase() ?? '';
  if (SAFETY_ORDER.some((p) => on.startsWith(p))) return true;
  return /^F-/i.test(h.name) || / F-/i.test(h.name);
}

/** Join key for addresses: peripheral and process-image forms are the same signal (%PIW256 = %IW256). */
function joinKey(address: string): string {
  return address.replace(/^%PI/, '%I').replace(/^%PQ/, '%Q');
}

const part = (v: string | number | undefined) => (v === undefined ? '' : String(v));

export function buildIoList(v: Pick<LoadedVersion, 'model' | 'index'>): IoPoint[] {
  const { model, index } = v;
  const tagsByAddr = new Map<string, Tag>();
  for (const t of model.tags) {
    if (!t.address) continue;
    const k = joinKey(t.address);
    if (!tagsByAddr.has(k)) tagsByAddr.set(k, t);
  }
  const uses = (address: string, tag?: Tag) => {
    const keys = new Set<string>([`addr:${address}`, `addr:${address.replace(/^%I/, '%PI').replace(/^%Q/, '%PQ')}`]);
    if (tag) keys.add(`tag:${tag.name}`);
    let n = 0;
    for (const k of keys) n += index.locations.get(k)?.length ?? 0;
    return n;
  };

  const modules = model.hardware.filter((h) => h.addresses?.length);
  // Byte ranges per area covered by fail-safe modules.
  const safetyBytes = new Set<string>();
  for (const h of modules.filter(isSafetyModule)) for (const a of h.addresses!) for (let b = a.start; b < a.start + a.length; b++) safetyBytes.add(`${a.area}${b}`);

  const points: IoPoint[] = [];
  const seenKeys = new Map<string, number>();
  for (const h of modules) {
    const analog = isAnalogModule(h);
    const safetyModule = isSafetyModule(h);
    let channel = 0;
    let stationKey = part(h.station);
    const probe = `${stationKey}/${part(h.rack)}/${part(h.slot)}/${part(h.subslot)}/`;
    // Two DP/PN devices with the same station name and slot: tell them apart by network address.
    if (seenKeys.has(probe) && seenKeys.get(probe) !== modules.indexOf(h)) stationKey = `${stationKey}@${h.networkAddress ?? modules.indexOf(h)}`;
    else seenKeys.set(probe, modules.indexOf(h));
    for (const range of h.addresses!) {
      const direction = range.area === 'I' ? 'input' : 'output';
      const words = analog ? Math.floor(range.length / 2) : 0;
      const count = analog ? words : range.length * 8;
      for (let i = 0; i < count; i++, channel++) {
        const byte = analog ? range.start + i * 2 : range.start + Math.floor(i / 8);
        const address = analog ? `%${range.area}W${byte}` : `%${range.area}${byte}.${i % 8}`;
        const tag = tagsByAddr.get(address);
        const safety = safetyModule || safetyBytes.has(`${range.area}${byte}`) || (analog && safetyBytes.has(`${range.area}${byte + 1}`));
        const p: IoPoint = {
          key: `${stationKey}/${part(h.rack)}/${part(h.slot)}/${part(h.subslot)}/${channel}`,
          channel,
          direction,
          signal: analog ? 'analog' : 'digital',
          address,
          safety,
          uses: uses(address, tag),
        };
        if (h.station !== undefined) p.station = h.station;
        if (h.rack !== undefined) p.rack = h.rack;
        if (h.slot !== undefined) p.slot = h.slot;
        if (h.subslot !== undefined) p.subslot = h.subslot;
        p.moduleName = h.name;
        if (h.orderNumber) p.moduleOrderNumber = h.orderNumber;
        if (tag) {
          p.symbol = tag.name;
          if (tag.comment) p.comment = tag.comment;
          p.datatype = tag.datatype;
        }
        points.push(p);
      }
    }
  }

  // Tags on inputs/outputs that no module covers.
  const covered = (area: 'I' | 'Q', startBit: number, bits: number) =>
    modules.some((h) => h.addresses!.some((a) => a.area === area && startBit < (a.start + a.length) * 8 && a.start * 8 < startBit + bits));
  const extra: IoPoint[] = [];
  for (const t of model.tags) {
    if (!t.address) continue;
    const pa = parseAddress(t.address);
    if (!pa) continue;
    const area = pa.area === 'I' || pa.area === 'PI' ? 'I' : pa.area === 'Q' || pa.area === 'PQ' ? 'Q' : undefined;
    if (!area) continue;
    const bits = pa.width === 'X' ? 1 : pa.width === 'B' ? 8 : pa.width === 'W' ? 16 : 32;
    if (covered(area, pa.byte * 8 + (pa.bit ?? 0), bits)) continue;
    const address = joinKey(t.address);
    extra.push({
      key: `addr:${address}`,
      channel: pa.bit ?? 0,
      direction: area === 'I' ? 'input' : 'output',
      signal: pa.width === 'X' ? 'digital' : pa.width === 'B' ? 'digital' : 'analog',
      address,
      symbol: t.name,
      ...(t.comment ? { comment: t.comment } : {}),
      datatype: t.datatype,
      safety: false,
      uses: uses(address, t),
      noModule: true,
    });
  }

  const cmp = (a: string | number | undefined, b: string | number | undefined) => {
    if (a === b) return 0;
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    return typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b));
  };
  points.sort((a, b) => cmp(a.station, b.station) || cmp(a.rack, b.rack) || cmp(a.slot, b.slot) || cmp(a.subslot, b.subslot) || a.channel - b.channel || a.key.localeCompare(b.key));
  extra.sort((a, b) => a.address.localeCompare(b.address, 'en', { numeric: true }));
  const seen = new Set<string>();
  return [...points, ...extra].filter((p) => (seen.has(p.key) ? false : (seen.add(p.key), true)));
}

const cache = new WeakMap<object, IoPoint[]>();

/** I/O list of a loaded version, cached as long as the version stays in the version cache. */
export function ioListFor(v: LoadedVersion): IoPoint[] {
  let list = cache.get(v);
  if (!list) cache.set(v, (list = buildIoList(v)));
  return list;
}

/** One CSV field for Excel with ';' as separator. Formula-looking text is prefixed so Excel does not run it. */
export function csvField(v: unknown): string {
  let s = v === undefined || v === null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const csvLine = (fields: unknown[]) => fields.map(csvField).join(';');

/** UTF-8 BOM so Excel (Swedish locale) opens it with the right encoding and separator. */
export const CSV_BOM = '﻿';

export const IO_CSV_HEADER = ['Station', 'Rack', 'Slot', 'Subslot', 'Channel', 'Module', 'Order number', 'Direction', 'Signal', 'Address', 'Symbol', 'Comment', 'Data type', 'Safety', 'Uses'];

/** The I/O list as table rows (IO_CSV_HEADER order), shared by the CSV and the Excel download. */
export function ioRows(points: IoPoint[]): (string | number | undefined)[][] {
  return points.map((p) => [
    p.station,
    p.rack,
    p.slot,
    p.subslot,
    p.noModule ? '' : p.channel,
    p.noModule ? '(no module)' : p.moduleName,
    p.moduleOrderNumber,
    p.direction,
    p.signal,
    p.address,
    p.symbol,
    p.comment,
    p.datatype,
    p.safety ? 'yes' : 'no',
    p.uses,
  ]);
}

export function ioCsv(points: IoPoint[]): string {
  const lines = [csvLine(IO_CSV_HEADER), ...ioRows(points).map(csvLine)];
  return CSV_BOM + lines.join('\r\n') + '\r\n';
}
