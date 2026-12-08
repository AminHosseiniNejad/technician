/** Pure helpers for the I/O list: grouping by station/rack/slot, safety split, search, xref key. */
import type { IoPoint, LoopCheck, LoopPointResult, LoopResult } from '@technician/api-contract';

export interface IoGroup {
  /** Stable group id: "<station>/<rack>/<slot>" or "no-module". */
  id: string;
  station?: string;
  rack?: number;
  slot?: number;
  moduleName?: string;
  moduleOrderNumber?: string;
  noModule: boolean;
  points: IoPoint[];
}

export function comparePoints(a: IoPoint, b: IoPoint): number {
  return (
    Number(!!a.noModule) - Number(!!b.noModule) ||
    (a.station ?? '').localeCompare(b.station ?? '') ||
    (a.rack ?? 0) - (b.rack ?? 0) ||
    (a.slot ?? 0) - (b.slot ?? 0) ||
    (a.subslot ?? 0) - (b.subslot ?? 0) ||
    (a.direction === b.direction ? 0 : a.direction === 'input' ? -1 : 1) ||
    a.channel - b.channel ||
    a.address.localeCompare(b.address)
  );
}

/** Groups in contract order (station, rack, slot); points without a module come last in one group. */
export function groupIo(points: IoPoint[]): IoGroup[] {
  const groups = new Map<string, IoGroup>();
  for (const p of [...points].sort(comparePoints)) {
    const id = p.noModule ? 'no-module' : `${p.station ?? ''}/${p.rack ?? ''}/${p.slot ?? ''}`;
    let g = groups.get(id);
    if (!g) {
      g = { id, station: p.station, rack: p.rack, slot: p.slot, moduleName: p.moduleName, moduleOrderNumber: p.moduleOrderNumber, noModule: !!p.noModule, points: [] };
      groups.set(id, g);
    }
    g.points.push(p);
  }
  return [...groups.values()];
}

export function splitSafety(points: IoPoint[]): { normal: IoPoint[]; safety: IoPoint[] } {
  return { normal: points.filter((p) => !p.safety), safety: points.filter((p) => p.safety) };
}

export interface IoFilter {
  q?: string;
  direction?: IoPoint['direction'] | '';
  signal?: IoPoint['signal'] | '';
  /** Only points without a symbol (spare channels). */
  spareOnly?: boolean;
}

/** Address match ignores '%' and case so "i4.3" finds %I4.3. */
export function filterIo(points: IoPoint[], f: IoFilter): IoPoint[] {
  const q = f.q?.trim().toLowerCase().replace(/^%/, '');
  return points.filter(
    (p) =>
      (!f.direction || p.direction === f.direction) &&
      (!f.signal || p.signal === f.signal) &&
      (!f.spareOnly || !p.symbol) &&
      (!q ||
        p.address.toLowerCase().replace(/^%/, '').includes(q) ||
        [p.symbol, p.comment, p.moduleName, p.moduleOrderNumber, p.station, p.key].some((x) => x?.toLowerCase().includes(q))),
  );
}

/** Cross-reference key for the Code tab's xref sheet: the symbol when there is one, else the address. */
export function ioXrefKey(p: Pick<IoPoint, 'symbol' | 'address'>): string {
  return p.symbol ? `tag:${p.symbol}` : `addr:${p.address}`;
}

export function positionText(p: Pick<IoPoint, 'station' | 'rack' | 'slot' | 'subslot'>): string {
  const rs = [p.rack, p.slot, p.subslot].filter((x) => x !== undefined).join('.');
  return [p.station, rs].filter(Boolean).join(' / ');
}

// ---------------------------------------------------------------- loop check selection and progress

/** Points that may be chosen for a loop check: never safety points. */
export function selectableKeys(points: IoPoint[]): string[] {
  return points.filter((p) => !p.safety).map((p) => p.key);
}

/**
 * "Kontrollera om": keys that were nok or never recorded in a previous check,
 * limited to points that still exist and are selectable in this version.
 */
export function recheckKeys(previous: Pick<LoopCheck, 'pointKeys' | 'results'>, points: IoPoint[]): string[] {
  const allowed = new Set(selectableKeys(points));
  const latest = latestResults(previous.results);
  return previous.pointKeys.filter((k) => {
    const r = latest.get(k)?.result;
    return allowed.has(k) && (r === undefined || r === 'nok');
  });
}

/** Latest result per key (re-recording keeps history; the last one counts). */
export function latestResults(results: LoopPointResult[]): Map<string, LoopPointResult> {
  const m = new Map<string, LoopPointResult>();
  for (const r of results) {
    const prev = m.get(r.key);
    if (!prev || prev.at <= r.at) m.set(r.key, r);
  }
  return m;
}

export type PointState = LoopResult | 'open';

export function countStates(keys: string[], state: (key: string) => PointState): LoopCheck['counts'] {
  const c = { total: keys.length, ok: 0, nok: 0, na: 0, open: 0 };
  for (const k of keys) c[state(k)]++;
  return c;
}

/** CSV export of points; semicolon-separated with BOM for Swedish Excel, like the server's. */
export function ioToCsv(points: IoPoint[], header: string[]): string {
  const cell = (v: unknown) => {
    const s = v === undefined || v === null ? '' : String(v);
    return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = points.map((p) =>
    [p.station, p.rack, p.slot, p.subslot, p.channel, p.moduleName, p.moduleOrderNumber, p.direction, p.signal, p.address, p.symbol, p.comment, p.datatype, p.safety ? 'F' : '', p.uses, p.noModule ? 'x' : ''].map(cell).join(';'),
  );
  return '﻿' + [header.map(cell).join(';'), ...rows].join('\r\n') + '\r\n';
}
