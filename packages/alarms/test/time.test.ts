import { describe, expect, it } from 'vitest';
import { importFile, isoWeek, localToUtc, parseTimeMs, parseTimeString, toTimeMs } from '../src/index.js';

const TZ = 'Europe/Stockholm';
const wall = (y: number, mo: number, d: number, h: number, mi = 0, s = 0) => Date.UTC(y, mo - 1, d, h, mi, s);
const iso = (u: number) => new Date(u).toISOString();

describe('time zones and DST', () => {
  it('converts local wall clock to UTC with the zone offset (summer and winter)', () => {
    expect(iso(localToUtc(wall(2026, 7, 1, 12), TZ).utc)).toBe('2026-07-01T10:00:00.000Z');
    expect(iso(localToUtc(wall(2026, 12, 1, 12), TZ).utc)).toBe('2026-12-01T11:00:00.000Z');
    expect(iso(localToUtc(wall(2026, 7, 1, 12), 'America/New_York').utc)).toBe('2026-07-01T16:00:00.000Z');
    expect(localToUtc(wall(2026, 7, 1, 12), TZ).ambiguous).toBe(false);
  });

  it('detects the repeated autumn hour and resolves it from row order', () => {
    const first = localToUtc(wall(2026, 10, 25, 2, 10), TZ);
    expect(first.ambiguous).toBe(true);
    expect(iso(first.utc)).toBe('2026-10-25T00:10:00.000Z'); // CEST reading by default
    const prev = Date.parse('2026-10-25T00:50:00Z'); // 02:50 CEST already seen
    const second = localToUtc(wall(2026, 10, 25, 2, 5), TZ, prev);
    expect(iso(second.utc)).toBe('2026-10-25T01:05:00.000Z'); // 02:05 CET
  });

  it('reads a non-existent spring time with the earlier offset', () => {
    const r = localToUtc(wall(2026, 3, 29, 2, 30), TZ);
    expect(r.nonexistent).toBe(true);
    expect(iso(r.utc)).toBe('2026-03-29T01:30:00.000Z');
  });

  it('flags DST rows and out-of-order rows in an imported file, ascending or descending', () => {
    const rows = [
      ['25.10.2026 01:50:00', '1', '1'],
      ['25.10.2026 02:10:00', '2', '1'],
      ['25.10.2026 02:50:00', '2', '0'],
      ['25.10.2026 02:05:00', '3', '1'], // second pass through 02:xx (CET)
      ['25.10.2026 03:10:00', '3', '0'],
      ['25.10.2026 03:05:00', '4', '1'], // written with a clock behind
    ];
    const text = ['Time;Id;State', ...rows.map((r) => r.join(';'))].join('\n');
    const asc = importFile('alarm-log', 'a.csv', text, { timezone: TZ });
    expect(asc.records.map((r) => r.at)).toEqual([
      '2026-10-24T23:50:00.000Z',
      '2026-10-25T00:10:00.000Z',
      '2026-10-25T00:50:00.000Z',
      '2026-10-25T01:05:00.000Z',
      '2026-10-25T02:10:00.000Z',
      '2026-10-25T02:05:00.000Z',
    ]);
    expect(asc.records.map((r) => r.timeFlag)).toEqual([undefined, 'dst-ambiguous', 'dst-ambiguous', 'dst-ambiguous', undefined, 'out-of-order']);
    expect(asc.file.warnings.join(' ')).toMatch(/3 row\(s\) in the repeated autumn hour/);

    const desc = importFile('alarm-log', 'd.csv', ['Time;Id;State', ...rows.slice(0, 5).reverse().map((r) => r.join(';'))].join('\n'), { timezone: TZ });
    expect(desc.records.map((r) => r.at)).toEqual([
      '2026-10-25T02:10:00.000Z',
      '2026-10-25T01:05:00.000Z',
      '2026-10-25T00:50:00.000Z',
      '2026-10-25T00:10:00.000Z',
      '2026-10-24T23:50:00.000Z',
    ]);
    expect(desc.records.some((r) => r.timeFlag === 'out-of-order')).toBe(false);
  });

  it('the same file in another zone shifts by the offset', () => {
    const text = 'Time;Id\n2026-06-01 10:00:00;1\n';
    expect(importFile('alarm-log', 'a', text, { timezone: 'UTC' }).records[0]!.at).toBe('2026-06-01T10:00:00.000Z');
    expect(importFile('alarm-log', 'a', text, { timezone: TZ }).records[0]!.at).toBe('2026-06-01T08:00:00.000Z');
    expect(importFile('alarm-log', 'a', 'Time;Id\n2026-06-01T10:00:00Z;1\n', { timezone: TZ }).records[0]!.at).toBe('2026-06-01T10:00:00.000Z');
  });

  it('parses time formats and Time_ms', () => {
    expect(parseTimeString('6/1/2026 1:02:03 PM', 'mdy')).toEqual({ wall: wall(2026, 6, 1, 13, 2, 3) });
    expect(parseTimeString('01.06.2026 13:02:03,5', 'dmy')).toEqual({ wall: wall(2026, 6, 1, 13, 2, 3) + 500 });
    expect(parseTimeString('2026-06-01T13:02:03+02:00')).toEqual({ utc: wall(2026, 6, 1, 11, 2, 3) });
    expect(parseTimeString('nonsense')).toBeUndefined();
    const w = wall(2026, 10, 25, 2, 10) + 123;
    expect(parseTimeMs(toTimeMs(w))).toBe(w);
    expect(parseTimeMs('46320,5')).toBe(wall(2026, 10, 25, 12));
  });

  it('ISO weeks', () => {
    expect(isoWeek(Date.parse('2026-10-25T12:00:00Z'))).toBe('2026-W43');
    expect(isoWeek(Date.parse('2027-01-01T12:00:00Z'))).toBe('2026-W53');
    expect(isoWeek(Date.parse('2026-01-01T12:00:00Z'))).toBe('2026-W01');
  });
});
