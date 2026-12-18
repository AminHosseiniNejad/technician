import { describe, expect, it } from 'vitest';
import { exportHash, parseExport } from '../../src/index.js';
import type { InputFile } from '../../src/types.js';
import { loadFixtureFolder } from './helpers.js';

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Replace text in every XML file (a re-export writes new timestamps everywhere). */
function rewrite(files: InputFile[], from: RegExp, to: string): InputFile[] {
  return files.map((f) => (f.path.endsWith('.xml') || f.path.endsWith('.aml') ? { ...f, data: enc.encode(dec.decode(f.data).replace(from, to)) } : f));
}

describe('exportHash: identity of a program version', () => {
  const files = loadFixtureFolder();
  const base = exportHash(parseExport(files));

  it('ignores export timestamps, an added manifest.json and the file order', () => {
    const reexport = rewrite(files, /<Created>[^<]*<\/Created>/g, '<Created>2027-01-15T08:00:00.0000000Z</Created>');
    expect(reexport.some((f, i) => f.data.length === files[i]!.data.length && dec.decode(f.data) !== dec.decode(files[i]!.data))).toBe(true);
    const withManifest = [...reexport, { path: 'manifest.json', data: enc.encode('{"tool":"technician-tia-export","exportedAt":"2027-01-15T08:00:00Z"}') }];
    expect(exportHash(parseExport(withManifest))).toBe(base);
    expect(exportHash(parseExport([...files].reverse()))).toBe(base);
  });

  it('ignores the folder the export was packaged in', () => {
    const nested = files.map((f) => ({ ...f, path: `Export_2027-01-15/${f.path}` }));
    expect(exportHash(parseExport(nested))).toBe(base);
  });

  it('changes when the program changes', () => {
    const tagRenamed = rewrite(files, /"Start_PB"/g, '"Start_Button"');
    const changed = exportHash(parseExport(tagRenamed));
    expect(changed).not.toBe(base);
  });
});
