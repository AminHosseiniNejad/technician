import { parseAddress, type HardwareItem, type ProgramModel } from '@technician/program-model';

/** "<station>/<rack>/<slot>/<subslot>/<channel>", missing parts left empty (same as the I/O list). */
export function locationKey(item: Pick<HardwareItem, 'station' | 'rack' | 'slot' | 'subslot'>, channel: number): string {
  const s = (v: number | undefined) => (v === undefined ? '' : String(v));
  return `${item.station ?? ''}/${s(item.rack)}/${s(item.slot)}/${s(item.subslot)}/${channel}`;
}

const ANALOG_ORDER = /^6ES7(331|332|134|135|531|532)/;

/** Analog module: AI/AO/AQ in the name, or an analog order number family. */
export function isAnalogModule(item: Pick<HardwareItem, 'name' | 'orderNumber'>): boolean {
  if (item.orderNumber && ANALOG_ORDER.test(item.orderNumber.replace(/\s+/g, '').toUpperCase())) return true;
  return /(^|[^A-Za-z])A[IOQ]($|[^A-Za-z])/.test(item.name);
}

export interface ChannelHit {
  key: string;
  item: HardwareItem;
  channel: number;
  signal: 'digital' | 'analog';
  direction: 'input' | 'output';
}

/**
 * Module channel behind an I/Q (or peripheral) address. Digital: channel = (byte - start) * 8 + bit;
 * analog: channel = (byte - start) / 2. First module whose range covers the byte wins.
 */
export function channelForAddress(model: ProgramModel, address: string): ChannelHit | undefined {
  const a = parseAddress(address);
  if (!a) return undefined;
  const area = a.area === 'I' || a.area === 'PI' ? 'I' : a.area === 'Q' || a.area === 'PQ' ? 'Q' : undefined;
  if (!area) return undefined;
  for (const item of model.hardware) {
    for (const r of item.addresses ?? []) {
      if (r.area !== area || a.byte < r.start || a.byte >= r.start + r.length) continue;
      const analog = isAnalogModule(item);
      const channel = analog ? Math.floor((a.byte - r.start) / 2) : (a.byte - r.start) * 8 + (a.bit ?? 0);
      return { key: locationKey(item, channel), item, channel, signal: analog ? 'analog' : 'digital', direction: area === 'I' ? 'input' : 'output' };
    }
  }
  return undefined;
}
