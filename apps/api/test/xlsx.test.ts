/** The minimal .xlsx writer: cell types, escaping, column names. */
import { describe, expect, it } from 'vitest';
import { unzipSync } from 'fflate';
import { columnName, xlsxSheet } from '../src/xlsx.js';

const sheetOf = (b: Buffer) => Buffer.from(unzipSync(new Uint8Array(b))['xl/worksheets/sheet1.xml']!).toString('utf8');

describe('xlsx writer', () => {
  it('names columns like Excel', () => {
    expect([0, 25, 26, 27, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'AB', 'ZZ', 'AAA']);
  });

  it('writes numbers as numbers and the rest as escaped text, never as formulas', () => {
    const s = sheetOf(xlsxSheet('Test', ['A', 'B', 'C', 'D'], [[3, '0001', '=SUM(A1)', 'a < b & "c"\u0007'], [undefined, null, true, '']]));
    expect(s).toContain('<c r="A2"><v>3</v></c>');
    expect(s).toContain('<c r="B2" t="inlineStr"><is><t xml:space="preserve">0001</t></is></c>');
    expect(s).toContain('<t xml:space="preserve">=SUM(A1)</t>');
    expect(s).not.toContain('<f>');
    expect(s).toContain('a &lt; b &amp; &quot;c&quot;</t>');
    expect(s).toContain('<c r="C3" t="inlineStr"><is><t xml:space="preserve">yes</t></is></c>');
    expect(s).toContain('<row r="3"><c r="C3"'); // empty cells are left out
  });

  it('cleans the sheet name', () => {
    const book = unzipSync(new Uint8Array(xlsxSheet('I/O list: v3 [draft] with a very long name indeed', ['A'], [])));
    const wb = Buffer.from(book['xl/workbook.xml']!).toString('utf8');
    expect(wb).toContain('<sheet name="I O list  v3  draft  with a ver" '); // 31 characters at most
  });
});
