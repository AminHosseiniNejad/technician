/**
 * Local HMI clock time -> UTC for an IANA zone, without dependencies (Intl offsets).
 * The HMI writes wall-clock time; in the repeated autumn hour each wall time exists twice.
 * We resolve it from row order (a time that goes back after the previous row took the
 * later, standard-time instant) and flag the record 'dst-ambiguous'.
 */

const formatters = new Map<string, Intl.DateTimeFormat>();
const offsetCache = new Map<string, number>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(tz, f);
  }
  return f;
}

/** Wall-clock components of a UTC instant in tz, as Date.UTC milliseconds. */
export function wallClock(utc: number, tz: string): number {
  if (tz === 'UTC' || tz === 'Etc/UTC') return utc;
  return utc + offsetAt(utc, tz);
}

/** Offset (local - UTC) in ms at a UTC instant. Cached per 15 minutes (zone transitions fall on those). */
export function offsetAt(utc: number, tz: string): number {
  if (tz === 'UTC' || tz === 'Etc/UTC') return 0;
  const bucket = Math.floor(utc / 900000);
  const ck = `${tz}|${bucket}`;
  const hit = offsetCache.get(ck);
  if (hit !== undefined) return hit;
  const at = bucket * 900000;
  const p: Record<string, number> = {};
  for (const part of formatter(tz).formatToParts(new Date(at))) {
    if (part.type !== 'literal') p[part.type] = Number(part.value);
  }
  const wall = Date.UTC(p.year!, p.month! - 1, p.day!, p.hour! % 24, p.minute!, p.second!);
  const off = wall - at;
  if (offsetCache.size > 200000) offsetCache.clear();
  offsetCache.set(ck, off);
  return off;
}

export interface Resolved {
  utc: number;
  ambiguous: boolean;
  nonexistent: boolean;
}

/**
 * Convert a wall-clock time (Date.UTC of the local components) to UTC.
 * prevUtc: UTC of the chronologically previous row of the same file, to resolve the repeated hour.
 */
export function localToUtc(wall: number, tz: string, prevUtc?: number): Resolved {
  if (tz === 'UTC' || tz === 'Etc/UTC') return { utc: wall, ambiguous: false, nonexistent: false };
  const oA = offsetAt(wall - 12 * 3600000, tz);
  const oB = offsetAt(wall + 12 * 3600000, tz);
  const cands = [...new Set([wall - oA, wall - oB])].filter((c) => offsetAt(c, tz) === wall - c).sort((a, b) => a - b);
  if (cands.length === 0) {
    // Spring-forward gap: the time does not exist; read it with the earlier offset.
    return { utc: wall - oA, ambiguous: false, nonexistent: true };
  }
  if (cands.length === 1) return { utc: cands[0]!, ambiguous: false, nonexistent: false };
  const [early, late] = [cands[0]!, cands[cands.length - 1]!];
  // The previous row is already past the early reading: the clock went back, take the late one.
  const useLate = prevUtc !== undefined && prevUtc > early + 1000 && prevUtc <= late + 1000;
  return { utc: useLate ? late : early, ambiguous: true, nonexistent: false };
}

export type DateOrder = 'dmy' | 'mdy' | 'ymd';

export type ParsedTime = { wall: number } | { utc: number };

const RE_ISO =
  /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ]+(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i;
const RE_YMD_SLASH = /^(\d{4})[/.](\d{1,2})[/.](\d{1,2})(?:[ ,T]+(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?\s*(AM|PM)?)?$/i;
const RE_DMY = /^(\d{1,2})([./-])(\d{1,2})\2(\d{2,4})(?:[ ,T]+(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?\s*(AM|PM)?)?$/i;

function frac(s: string | undefined): number {
  if (!s) return 0;
  return Math.round(Number(`0.${s}`) * 1000);
}

function hour12(h: number, ampm: string | undefined): number {
  if (!ampm) return h;
  const pm = ampm.toUpperCase() === 'PM';
  if (h === 12) return pm ? 12 : 0;
  return pm ? h + 12 : h;
}

/** Parse a time string into wall-clock ms (or a UTC instant when it carries Z/offset). */
export function parseTimeString(raw: string, order: DateOrder = 'dmy'): ParsedTime | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  let m = RE_ISO.exec(s);
  if (m) {
    const wall = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0), frac(m[7]));
    if (m[8]) {
      if (m[8].toUpperCase() === 'Z') return { utc: wall };
      const sign = m[8][0] === '-' ? -1 : 1;
      const digits = m[8].slice(1).replace(':', '');
      const off = sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4))) * 60000;
      return { utc: wall - off };
    }
    return { wall };
  }
  m = RE_YMD_SLASH.exec(s);
  if (m) {
    return { wall: Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, hour12(+(m[4] ?? 0), m[8]), +(m[5] ?? 0), +(m[6] ?? 0), frac(m[7])) };
  }
  m = RE_DMY.exec(s);
  if (m) {
    let a = +m[1]!;
    let b = +m[3]!;
    let y = +m[4]!;
    if (y < 100) y += 2000;
    if (order === 'mdy') [a, b] = [b, a];
    if (b < 1 || b > 12 || a < 1 || a > 31) return undefined;
    return { wall: Date.UTC(y, b - 1, a, hour12(+(m[5] ?? 0), m[9]), +(m[6] ?? 0), +(m[7] ?? 0), frac(m[8])) };
  }
  return undefined;
}

/** Decide day/month order from a sample of time strings. */
export function detectDateOrder(samples: string[]): DateOrder {
  let dmy = 0;
  let mdy = 0;
  let sep = '';
  for (const s of samples) {
    const m = /^(\d{1,2})([./-])(\d{1,2})\2\d{2,4}/.exec(s.trim());
    if (!m) continue;
    sep ||= m[2]!;
    if (+m[1]! > 12) dmy++;
    if (+m[3]! > 12) mdy++;
  }
  if (dmy > mdy) return 'dmy';
  if (mdy > dmy) return 'mdy';
  return sep === '/' ? 'mdy' : 'dmy';
}

/**
 * WinCC Time_ms: an OLE automation date (days since 1899-12-30, local time) times 1e6,
 * e.g. "46320541666.6667" = 46320.541666 days. Plain OLE days are accepted too.
 */
export function parseTimeMs(raw: string): number | undefined {
  const n = Number(raw.trim().replace(',', '.'));
  if (!Number.isFinite(n) || n <= 0) return undefined;
  let days: number;
  if (n > 1e9) days = n / 1e6;
  else if (n > 10000 && n < 200000) days = n;
  else return undefined;
  return Math.round((days - 25569) * 86400000);
}

/** Inverse of parseTimeMs (for fixtures): wall-clock ms -> WinCC Time_ms text. */
export function toTimeMs(wall: number): string {
  return ((wall / 86400000 + 25569) * 1e6).toFixed(4);
}

/** ISO week label of a UTC instant, e.g. "2026-W43". */
export function isoWeek(utc: number): string {
  const d = new Date(utc);
  const day = (d.getUTCDay() + 6) % 7; // Mon=0
  const thursday = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day + 3);
  const year = new Date(thursday).getUTCFullYear();
  const jan4 = Date.UTC(year, 0, 4);
  const jan4day = (new Date(jan4).getUTCDay() + 6) % 7;
  const week1Thursday = jan4 - jan4day * 86400000 + 3 * 86400000;
  const week = 1 + Math.round((thursday - week1Thursday) / (7 * 86400000));
  return `${year}-W${String(week).padStart(2, '0')}`;
}
