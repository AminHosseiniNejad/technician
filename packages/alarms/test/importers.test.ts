import { describe, expect, it } from 'vitest';
import { decodeBytes, encodeWindows1252, importFile, parseCsv } from '../src/index.js';

const UTC = { timezone: 'UTC' };
const STO = { timezone: 'Europe/Stockholm' };

function utf16le(text: string, bom = true): Uint8Array {
  const out = new Uint8Array((bom ? 2 : 0) + text.length * 2);
  let o = 0;
  if (bom) {
    out[o++] = 0xff;
    out[o++] = 0xfe;
  }
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    out[o++] = c & 0xff;
    out[o++] = c >> 8;
  }
  return out;
}

describe('decoding and CSV', () => {
  it('decodes UTF-8 BOM, UTF-16 LE/BE and falls back to Windows-1252', () => {
    expect(decodeBytes(new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0xc3, 0xb6])).text).toBe('aö');
    expect(decodeBytes(utf16le('Nödstopp')).text).toBe('Nödstopp');
    expect(decodeBytes(utf16le('Nödstopp;x', false))).toEqual({ text: 'Nödstopp;x', encoding: 'utf-16le' });
    expect(decodeBytes(new Uint8Array([0xfe, 0xff, 0x00, 0xf6])).text).toBe('ö');
    const cp = decodeBytes(encodeWindows1252('Överlast – €'));
    expect(cp).toEqual({ text: 'Överlast – €', encoding: 'windows-1252' });
  });

  it('parses quotes, doubled quotes, separators and sep= lines', () => {
    expect(parseCsv('"a;b";"c""d"\r\n1;2\r\n')).toEqual([['a;b', 'c"d'], ['1', '2']]);
    expect(parseCsv('a\tb\n1\t2')).toEqual([['a', 'b'], ['1', '2']]);
    expect(parseCsv('a,b\n1,2')).toEqual([['a', 'b'], ['1', '2']]);
    expect(parseCsv('sep=,\na,b;c\n')).toEqual([['a', 'b;c']]);
  });
});

const ADV_HEADER =
  '"Time_ms";"MsgProc";"StateAfter";"MsgClass";"MsgNumber";"Var1";"Var2";"Var3";"Var4";"Var5";"Var6";"Var7";"Var8";"TimeString";"MsgText";"PLC"';
const advRow = (timeMs: string, state: number, cls: number, num: number, ts: string, text: string) =>
  [timeMs, 1, state, cls, num, '', '', '', '', '', '', '', '', ts, text, 'PLC_1'].map((x) => `"${x}"`).join(';');

describe('alarm-log importers', () => {
  it('WinCC Comfort/Advanced CSV in Windows-1252 (TimeString preferred, ms from Time_ms)', () => {
    // 46320.541666... days = 2026-10-25 13:00:00 local; Time_ms carries .250 s
    const text = [
      ADV_HEADER,
      advRow('46309541669.5602', 1, 1, 3, '14.10.2026 13:00:00', 'Motor M1 överlast'),
      advRow('46309541700.0000', 2, 1, 3, '14.10.2026 13:00:02', 'Motor M1 överlast'),
      advRow('46309542361.1111', 0, 1, 3, '14.10.2026 13:01:00', 'Motor M1 överlast'),
      advRow('', 1, 3, 110001, '14.10.2026 13:02:00', 'Larmbuffert överfyllning'),
      advRow('', 1, 2, 14, '14.10.2026 13:03:00', 'Motor M2 temperatur hög'),
    ].join('\r\n');
    const { file, records } = importFile('alarm-log', 'log.csv', encodeWindows1252(text), { ...STO, fileId: 'f1' });
    expect(file.format).toBe('wincc-advanced-csv');
    expect(file.rows).toBe(5);
    expect(file.warnings).toContain('Decoded as windows-1252');
    expect(records.map((r) => r.event)).toEqual(['raise', 'ack', 'clear', 'raise', 'raise']);
    expect(records[0]).toMatchObject({ alarmId: '3', text: 'Motor M1 överlast', alarmClass: 'Errors', fileId: 'f1', plc: 'PLC_1' });
    // 13:00 CEST = 11:00 UTC; ms .250 come from Time_ms (0.5416695602 days -> 13:00:00.250)
    expect(records[0]!.at).toBe('2026-10-14T11:00:00.250Z');
    expect(records[2]!.at).toBe('2026-10-14T11:01:00.000Z');
    expect(records[3]).toMatchObject({ alarmId: 'S110001', alarmClass: 'System', overflow: true });
    expect(records[4]!.alarmClass).toBe('Warnings');
    expect(file.firstAt).toBe('2026-10-14T11:00:00.250Z');
    expect(file.lastAt).toBe('2026-10-14T11:03:00.000Z');
  });

  it('falls back to Time_ms when TimeString is missing (WinCC flexible, no PLC column)', () => {
    const text = [
      '"Time_ms";"MsgProc";"StateAfter";"MsgClass";"MsgNumber";"Var1";"TimeString";"MsgText"',
      '"46309541666.6667";"1";"1";"1";"7";"";"";"Pump P1 dry run"',
    ].join('\n');
    const { file, records } = importFile('alarm-log', 'flex.csv', text, STO);
    expect(file.format).toBe('wincc-flexible-csv');
    expect(records[0]!.at).toBe('2026-10-14T11:00:00.000Z');
  });

  it('WinCC Unified CSV, English headers, UTF-16 LE: one row per instance -> raise/clear/ack', () => {
    const text = [
      'ID;Name;Event text;Raise time;Clear time;Acknowledgment time;State;Alarm class',
      '12;Door_Alarm;Guard door open;2026-03-02 08:00:00.500;2026-03-02 08:01:00;2026-03-02 08:00:30;Cleared;Alarm',
      '13;Air;Air pressure low;2026-03-02 08:05:00;;;Raised;Warning',
    ].join('\r\n');
    const { file, records } = importFile('alarm-log', 'unified.csv', utf16le(text), UTC);
    expect(file.format).toBe('wincc-unified-csv');
    expect(records.map((r) => `${r.alarmId}:${r.event}@${r.at}`)).toEqual([
      '12:raise@2026-03-02T08:00:00.500Z',
      '12:clear@2026-03-02T08:01:00.000Z',
      '12:ack@2026-03-02T08:00:30.000Z',
      '13:raise@2026-03-02T08:05:00.000Z',
    ]);
    expect(records[3]!.alarmClass).toBe('Warning');
  });

  it('WinCC Unified CSV, German headers, tab separated, case-insensitive', () => {
    const text = ['NUMMER\tMeldetext\tKommend\tGehend\tQuittiert\tMeldeklasse', '5\tNot-Halt betätigt\t02.03.2026 09:00:00\t02.03.2026 09:02:00\t\tFehler'].join(
      '\n',
    );
    const { file, records } = importFile('alarm-log', 'de.csv', '﻿' + text, { timezone: 'Europe/Berlin' });
    expect(file.format).toBe('wincc-unified-csv');
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({ alarmId: '5', text: 'Not-Halt betätigt', alarmClass: 'Fehler', event: 'raise', at: '2026-03-02T08:00:00.000Z' });
    expect(records[1]).toMatchObject({ event: 'clear', at: '2026-03-02T08:02:00.000Z' });
  });

  it('generic CSV with a header (any order, state words) and without one', () => {
    const withHeader = ['Class,State,Text,Id,Time', 'Errors,raised,Jam,7,2026-03-02 10:00:00', 'Errors,cleared,Jam,7,2026-03-02 10:00:30', 'Errors,ack,Jam,7,2026-03-02 10:00:40'].join(
      '\n',
    );
    const a = importFile('alarm-log', 'g.csv', withHeader, UTC);
    expect(a.file.format).toBe('generic-csv');
    expect(a.records.map((r) => r.event)).toEqual(['raise', 'clear', 'ack']);
    expect(a.records[0]).toMatchObject({ alarmId: '7', text: 'Jam', alarmClass: 'Errors' });

    const noHeader = ['2026-03-02 10:00:00;7;Jam;1;Errors', '2026-03-02 10:00:30;7;Jam;0;Errors'].join('\n');
    const b = importFile('alarm-log', 'g2.csv', noHeader, UTC);
    expect(b.file.format).toBe('generic-csv');
    expect(b.file.warnings.join()).toMatch(/No recognised header/);
    expect(b.records.map((r) => r.event)).toEqual(['raise', 'clear']);
  });
});

describe('hmi-alarms, tag-log and stop list importers', () => {
  it('HMI alarm configuration (TIA-style headers)', () => {
    const text = ['ID;Name;Alarm text [en-US], Alarm text;Class;Trigger tag;Trigger bit', '1;EStop_Alarm;Emergency stop;Errors;"EStop_Word";3', '2;Info;Shift change;Information;;'].join(
      '\n',
    );
    const { file, records } = importFile('hmi-alarms', 'hmi.csv', text, UTC);
    expect(file.format).toBe('hmi-alarms-csv');
    expect(records[0]).toEqual({ id: '1', text: 'Emergency stop', alarmClass: 'Errors', triggerTag: 'EStop_Word', triggerBit: 3 });
    expect(records[1]).toEqual({ id: '2', text: 'Shift change', alarmClass: 'Information' });
  });

  it('WinCC tag logging CSV, skipping validity 0', () => {
    const text = [
      '"VarName";"TimeString";"VarValue";"Validity";"Time_ms"',
      '"Line_Run";"02.03.2026 08:00:00";"1";"1";""',
      '"Line_Run";"02.03.2026 08:10:00";"0";"0";""',
      '"Line_Mode";"02.03.2026 08:10:00";"2";"1";""',
    ].join('\n');
    const { file, records } = importFile('tag-log', 'tags.csv', text, UTC);
    expect(file.format).toBe('wincc-taglog-csv');
    expect(records.map((r) => `${r.tag}=${r.value}`)).toEqual(['Line_Run=1', 'Line_Mode=2']);
    expect(file.warnings.join()).toMatch(/validity 0/);
  });

  it('generic wide tag log (time;tagA;tagB)', () => {
    const { file, records } = importFile('tag-log', 'w.csv', 'Time;Run;Mode\n2026-03-02 08:00:00;1;1\n2026-03-02 08:05:00;0;\n', UTC);
    expect(file.format).toBe('generic-wide-csv');
    expect(records.map((r) => `${r.tag}=${r.value}@${r.at.slice(11, 16)}`)).toEqual(['Run=1@08:00', 'Mode=1@08:00', 'Run=0@08:05']);
  });

  it('stop list: planned yes/ja/1, cause, US dates', () => {
    const text = [
      'Start,End,Planned,Cause',
      '3/2/2026 8:00 AM,3/2/2026 8:30 AM,yes,Setup',
      '3/14/2026 1:15 PM,3/14/2026 1:20 PM,no,Jam at outfeed',
      '3/15/2026 2:00 PM,,1,',
    ].join('\n');
    const { file, records } = importFile('stops', 'stops.csv', text, UTC);
    expect(file.format).toBe('stop-list-csv');
    expect(records[0]).toMatchObject({ start: '2026-03-02T08:00:00.000Z', end: '2026-03-02T08:30:00.000Z', planned: true, cause: 'Setup' });
    expect(records[1]).toMatchObject({ start: '2026-03-14T13:15:00.000Z', planned: false, cause: 'Jam at outfeed' });
    expect(records[2]).toMatchObject({ planned: true });
    expect(records[2]!.end).toBeUndefined();
    const sv = importFile('stops', 's.csv', 'Start;Slut;Planerad;Orsak\n2026-03-02 08:00;2026-03-02 09:00;ja;Receptbyte\n', STO);
    expect(sv.records[0]).toMatchObject({ start: '2026-03-02T07:00:00.000Z', planned: true, cause: 'Receptbyte' });
  });
});
