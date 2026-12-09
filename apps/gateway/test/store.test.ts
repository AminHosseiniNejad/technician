import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SampleStore } from '../src/store.js';

const sample = (i: number) => ({ t: 's' as const, key: 'tag:Level_Raw', serverTime: new Date().toISOString(), value: i, quality: 'Good' });

describe('SampleStore', () => {
  it('keeps unacked rows across a restart and continues the sequence', () => {
    const dir = mkdtempSync(join(tmpdir(), 'technician-store-'));
    const a = new SampleStore({ dir });
    for (let i = 0; i < 10; i++) a.add(sample(i));
    a.flush();
    a.ack(4);
    const b = new SampleStore({ dir });
    expect(b.backlog()).toBe(6);
    expect(b.unacked().map((r) => r.seq)).toEqual([5, 6, 7, 8, 9, 10]);
    expect(b.add(sample(10)).seq).toBe(11);
  });

  it('drops the oldest segments above the size cap and counts them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'technician-store-'));
    const s = new SampleStore({ dir, maxBytes: 4000, segmentBytes: 1000 });
    for (let i = 0; i < 100; i++) {
      s.add(sample(i));
      if (i % 5 === 4) s.flush();
    }
    s.flush();
    expect(s.bytes()).toBeLessThanOrEqual(4000 + 1100);
    expect(s.droppedRows).toBeGreaterThan(0);
    const rows = s.unacked();
    expect(rows[rows.length - 1].seq).toBe(100);
    expect(rows.length + s.droppedRows).toBe(100);
  });
});
