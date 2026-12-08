/**
 * Absolute address normalisation for S7 programs.
 *
 * Accepts English (IEC) and German (SIMATIC) mnemonics, with or without "%",
 * with or without spaces, and TIA's ":P" peripheral suffix. Returns one
 * canonical form so the cross-reference can join Classic and TIA programs:
 *
 *   E 0.0, I0.0, %I0.0        -> %I0.0
 *   AW 4, QW4                 -> %QW4
 *   PEW 256, PIW256, %IW256:P -> %PIW256
 *   Z 3, C3                   -> %C3
 *   DB10.DBX 2.1              -> %DB10.DBX2.1
 *   DIW 4                     -> %DIW4      (open instance DB: unresolved owner)
 *   L 0.0, LW2                -> %L0.0, %LW2
 *
 * Returns undefined for anything that is not an absolute data address
 * (symbols, block references like FC5, literals).
 */

export type AddressArea = 'I' | 'Q' | 'M' | 'PI' | 'PQ' | 'L' | 'T' | 'C' | 'DB' | 'DI';
export type AddressWidth = 'X' | 'B' | 'W' | 'D';

export interface ParsedAddress {
  area: AddressArea;
  /** DB number for area DB; undefined for DI (instance DB opened at runtime). */
  db?: number;
  width: AddressWidth;
  byte: number;
  /** Bit 0..7 for width X. */
  bit?: number;
}

const AREA_ALIASES: Record<string, AddressArea> = {
  I: 'I',
  E: 'I',
  Q: 'Q',
  A: 'Q',
  M: 'M',
  PI: 'PI',
  PE: 'PI',
  PQ: 'PQ',
  PA: 'PQ',
  L: 'L',
};

const SIMPLE = /^%?\s*(PI|PE|PQ|PA|I|E|Q|A|M|L)\s*([BWD])?\s*(\d+)(?:\.(\d))?\s*(:P)?$/i;
const TIMER_COUNTER = /^%?\s*([TCZ])\s*(\d+)$/i;
const DB_ADDR = /^%?\s*DB\s*(\d+)\s*\.\s*DB([XBWD])\s*(\d+)(?:\.(\d))?$/i;
const DI_ADDR = /^%?\s*DI([XBWD])\s*(\d+)(?:\.(\d))?$/i;
const DB_SHORT = /^%?\s*DB([XBWD])\s*(\d+)(?:\.(\d))?$/i;

export function parseAddress(input: string): ParsedAddress | undefined {
  const s = input.trim();

  let m = DB_ADDR.exec(s);
  if (m) return withBit({ area: 'DB', db: Number(m[1]), width: m[2]!.toUpperCase() as AddressWidth, byte: Number(m[3]) }, m[4]);

  m = DI_ADDR.exec(s);
  if (m) return withBit({ area: 'DI', width: m[1]!.toUpperCase() as AddressWidth, byte: Number(m[2]) }, m[3]);

  // "DBX 2.1" without a DB number: refers to the currently open DB (STL), owner unknown.
  m = DB_SHORT.exec(s);
  if (m) return withBit({ area: 'DB', width: m[1]!.toUpperCase() as AddressWidth, byte: Number(m[2]) }, m[3]);

  m = TIMER_COUNTER.exec(s);
  if (m) {
    const letter = m[1]!.toUpperCase();
    return { area: letter === 'T' ? 'T' : 'C', width: 'W', byte: Number(m[2]) };
  }

  m = SIMPLE.exec(s);
  if (m) {
    let area = AREA_ALIASES[m[1]!.toUpperCase()]!;
    const widthLetter = m[2]?.toUpperCase() as 'B' | 'W' | 'D' | undefined;
    if (m[5]) {
      // TIA ":P" suffix = peripheral access
      if (area === 'I') area = 'PI';
      else if (area === 'Q') area = 'PQ';
      else return undefined;
    }
    if (widthLetter) {
      if (m[4] !== undefined) return undefined; // "MW10.1" is not valid
      return { area, width: widthLetter, byte: Number(m[3]) };
    }
    if (m[4] === undefined) return undefined; // "M10" without bit or width is not an address
    return withBit({ area, width: 'X', byte: Number(m[3]) }, m[4]);
  }
  return undefined;
}

function withBit(a: ParsedAddress, bit: string | undefined): ParsedAddress | undefined {
  if (a.width === 'X') {
    if (bit === undefined) return undefined;
    const b = Number(bit);
    if (b > 7) return undefined;
    return { ...a, bit: b };
  }
  if (bit !== undefined) return undefined;
  return a;
}

export function formatAddress(a: ParsedAddress): string {
  switch (a.area) {
    case 'T':
    case 'C':
      return `%${a.area}${a.byte}`;
    case 'DB':
      return `%${a.db !== undefined ? `DB${a.db}.` : ''}DB${a.width}${a.byte}${a.width === 'X' ? `.${a.bit}` : ''}`;
    case 'DI':
      return `%DI${a.width}${a.byte}${a.width === 'X' ? `.${a.bit}` : ''}`;
    default:
      return `%${a.area}${a.width === 'X' ? '' : a.width}${a.byte}${a.width === 'X' ? `.${a.bit}` : ''}`;
  }
}

/** Canonical address string, or undefined when the input is not an absolute address. */
export function normalizeAddress(input: string): string | undefined {
  const a = parseAddress(input);
  return a ? formatAddress(a) : undefined;
}

const WIDTH_BITS: Record<AddressWidth, number> = { X: 1, B: 8, W: 16, D: 32 };

/**
 * Bit range an address covers, for overlap checks in the cross-reference
 * (a write to %MW10 touches %M10.0..%M11.7). Timers and counters only
 * overlap themselves. Peripheral areas share the process-image address space
 * on purpose: %PIW256 and %IW256 refer to the same input bytes.
 */
export function addressRange(a: ParsedAddress): { space: string; startBit: number; bits: number } {
  if (a.area === 'T' || a.area === 'C') return { space: `${a.area}${a.byte}`, startBit: 0, bits: 1 };
  const space =
    a.area === 'DB' ? `DB${a.db ?? '?'}` : a.area === 'PI' ? 'I' : a.area === 'PQ' ? 'Q' : a.area;
  return { space, startBit: a.byte * 8 + (a.bit ?? 0), bits: WIDTH_BITS[a.width] };
}

export function addressesOverlap(x: ParsedAddress, y: ParsedAddress): boolean {
  const rx = addressRange(x);
  const ry = addressRange(y);
  if (rx.space !== ry.space || rx.space.endsWith('?') || rx.space === 'DI' || rx.space === 'L') return false;
  return rx.startBit < ry.startBit + ry.bits && ry.startBit < rx.startBit + rx.bits;
}

/** Block reference like FB10, FC 5, DB3, SFC 20, UDT 7, OB1 (not an address). */
export function parseBlockRef(input: string): { kind: 'OB' | 'FB' | 'FC' | 'DB' | 'UDT' | 'SFB' | 'SFC'; number: number } | undefined {
  const m = /^\s*(OB|FB|FC|DB|UDT|SFB|SFC)\s*(\d+)\s*$/i.exec(input);
  if (!m) return undefined;
  return { kind: m[1]!.toUpperCase() as 'OB', number: Number(m[2]) };
}
