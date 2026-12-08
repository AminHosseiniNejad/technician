import { normalizeOrderNumber, type HardwareItem, type HardwareType } from '@technician/program-model';
import type { DecodedFile, ParseContext } from '../types.js';

/**
 * STEP 7 Classic HW Config text export (.cfg). Only the item header lines and
 * address lists are read; everything else (BEGIN ... END parameter blocks,
 * SUBNET, PARAMETER lines) is ignored. Item headers look like:
 *
 *   STATION S7300 , "Conveyor_PLC"
 *   RACK 0, SLOT 2, "6ES7 315-2AH14-0AB0 V3.3", "CPU 315-2 DP"
 *   RACK 0, SLOT 2, SUBSLOT 1, "", "DP"
 *   DPSUBSYSTEM 1, DPADDRESS 3, "6ES7 153-1AA03-0XB0", "IM 153-1"
 *   DPSUBSYSTEM 1, DPADDRESS 3, SLOT 4, "6ES7 321-1BH02-0AA0", "DI16xDC24V"
 *   IOSUBSYSTEM 100, IOADDRESS 1, SLOT 1, "6ES7 ...", "..."
 *
 * The first quoted field is the order number, optionally followed by the
 * firmware (" V3.3"); the second is the name. After an item,
 * LOCAL_IN_ADDRESSES / LOCAL_OUT_ADDRESSES are followed by rows
 * `ADDRESS start, x, length, ...` (start byte and length in bytes).
 */
export function parseHardwareConfig(ctx: ParseContext, file: DecodedFile): void {
  let station: string | undefined;
  let current: HardwareItem | undefined;
  let area: 'I' | 'Q' | undefined;
  let depth = 0;
  const heads = new Map<string, HardwareItem>(); // distributed I/O heads by "DP1/3"
  const racks = new Map<number, HardwareItem>();
  let cpu: HardwareItem | undefined;
  const ids = new Set<string>();
  const items: HardwareItem[] = [];

  file.text.split(/\r?\n/).forEach((rawLine) => {
    const line = rawLine.trim();
    if (/^BEGIN\b/i.test(line)) {
      depth++;
      return;
    }
    if (/^END\b/i.test(line)) {
      depth = Math.max(0, depth - 1);
      return;
    }
    if (depth > 0) return; // parameter blocks

    let m: RegExpExecArray | null;
    if ((m = /^STATION\s+\S+\s*,\s*"([^"]*)"/i.exec(line))) {
      station = m[1];
      current = undefined;
      return;
    }
    if (/^LOCAL_IN_ADDRESSES\b/i.test(line)) return void (area = 'I');
    if (/^LOCAL_OUT_ADDRESSES\b/i.test(line)) return void (area = 'Q');
    if ((m = /^ADDRESS\s+(\d+)\s*,\s*\d+\s*,\s*(\d+)/i.exec(line))) {
      if (current && area) (current.addresses ??= []).push({ area, start: Number(m[1]), length: Number(m[2]) });
      return;
    }
    if (!/^(RACK|DPSUBSYSTEM|IOSUBSYSTEM)\s+\d+/i.test(line) || !line.includes('"')) {
      area = undefined;
      return;
    }

    area = undefined;
    const keys: Record<string, number> = {};
    for (const k of line.matchAll(/\b(RACK|SLOT|SUBSLOT|DPSUBSYSTEM|DPADDRESS|IOSUBSYSTEM|IOADDRESS)\s+(\d+)/gi)) {
      keys[k[1]!.toUpperCase()] = Number(k[2]);
    }
    const quoted = [...line.matchAll(/"([^"]*)"/g)].map((q) => q[1]!.trim());
    // DP / IO system lines without a station address describe the network, not a device.
    if (keys.DPSUBSYSTEM !== undefined && keys.DPADDRESS === undefined) return void (current = undefined);
    if (keys.IOSUBSYSTEM !== undefined && keys.IOADDRESS === undefined) return void (current = undefined);

    const { orderNumber, firmware } = splitOrder(quoted.length > 1 ? quoted[0]! : '');
    const name = quoted.length > 1 ? quoted[1]! : quoted[0]!;
    const item: HardwareItem = { id: '', name: name || orderNumber || '?', type: classify(orderNumber, name) };
    if (orderNumber) item.orderNumber = orderNumber;
    if (firmware) item.firmware = firmware;
    if (keys.SLOT !== undefined) item.slot = keys.SLOT;
    if (keys.SUBSLOT !== undefined) item.subslot = keys.SUBSLOT;

    const net = keys.DPSUBSYSTEM !== undefined ? `DP${keys.DPSUBSYSTEM}/${keys.DPADDRESS}` : keys.IOSUBSYSTEM !== undefined ? `PN${keys.IOSUBSYSTEM}/${keys.IOADDRESS}` : undefined;
    if (net) {
      item.networkAddress = String(keys.DPADDRESS ?? keys.IOADDRESS);
      const head = heads.get(net);
      if (keys.SLOT === undefined && !head) {
        heads.set(net, item);
        if (station) item.station = station;
        item.id = uniqueId(ids, `${station ?? 'station'}/${net}`);
      } else {
        item.station = head?.name ?? station;
        if (head) item.parentId = head.id;
        item.id = uniqueId(ids, `${station ?? 'station'}/${net}/S${keys.SLOT ?? 0}${keys.SUBSLOT !== undefined ? `.${keys.SUBSLOT}` : ''}`);
      }
    } else {
      item.rack = keys.RACK;
      if (station) item.station = station;
      const base = `${station ?? 'station'}/R${keys.RACK}`;
      if (keys.SLOT === undefined) {
        racks.set(keys.RACK!, item);
        item.id = uniqueId(ids, base);
      } else {
        item.id = uniqueId(ids, `${base}/S${keys.SLOT}${keys.SUBSLOT !== undefined ? `.${keys.SUBSLOT}` : ''}`);
        const parent = keys.SUBSLOT !== undefined ? items.find((x) => x.rack === keys.RACK && x.slot === keys.SLOT && x.subslot === undefined) : racks.get(keys.RACK!);
        if (parent) item.parentId = parent.id;
      }
    }
    if (item.type === 'cpu' && !cpu) cpu = item;
    items.push(item);
    current = item;
  });

  ctx.model.hardware.push(...items);
  if (cpu) {
    if (cpu.orderNumber) ctx.model.plc.cpuOrderNumber = cpu.orderNumber;
    if (cpu.firmware) ctx.model.plc.firmware = cpu.firmware;
    ctx.model.plc.name ??= cpu.station ?? cpu.name;
  }
  if (items.length === 0) {
    ctx.diag({ severity: 'warning', code: 'no-hardware', message: 'No hardware items found in HW Config export', file: file.path });
  }
}

function uniqueId(ids: Set<string>, base: string): string {
  let id = base;
  for (let n = 2; ids.has(id); n++) id = `${base}#${n}`;
  ids.add(id);
  return id;
}

/** "6ES7 315-2AH14-0AB0 V3.3" -> order number + firmware. Non order numbers give nothing. */
function splitOrder(s: string): { orderNumber?: string; firmware?: string } {
  const m = /^(.*?)(?:\s+(V\d+(?:\.\d+)*))?$/i.exec(s.trim());
  const on = m?.[1]?.trim() ?? '';
  if (!/^\d[A-Z]{2}\d/i.test(on.replace(/\s+/g, ''))) return {};
  return { orderNumber: normalizeOrderNumber(on), ...(m?.[2] ? { firmware: m[2].toUpperCase() } : {}) };
}

/** Module type by order number prefix, then by name. */
function classify(order: string | undefined, name: string): HardwareType {
  const o = (order ?? '').toUpperCase();
  if (/^6ES7(31\d|41\d|151-8|154-8)/.test(o)) return 'cpu';
  if (/^6ES7(307|407)|^6EP1/.test(o)) return 'ps';
  if (/^6ES7(32\d|33\d|13\d|14\d)/.test(o)) return 'io';
  if (/^6ES7(153|151|155|36\d|46\d)/.test(o)) return 'im';
  if (/^6GK7|^6ES7(34\d|44\d)/.test(o)) return 'cp';
  if (/^6ES7(35\d|45\d)/.test(o)) return 'fm';
  if (/^6SE|^6SL/.test(o)) return 'drive';
  if (/^6AV/.test(o)) return 'hmi';
  const n = name.toUpperCase();
  if (/\bCPU\b/.test(n)) return 'cpu';
  if (/^PS\b/.test(n)) return 'ps';
  if (/^IM\b/.test(n)) return 'im';
  if (/^CP\b/.test(n)) return 'cp';
  if (/^FM\b/.test(n)) return 'fm';
  if (/^(DI|DO|AI|AO|DX|SM)\d/.test(n)) return 'io';
  return 'other';
}
