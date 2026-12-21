import { describe, expect, it } from 'vitest';
import { migrateLegacyStorage } from './legacyStorage';

/** A Map-backed Storage (no DOM in these tests). */
function memoryStorage(init: Record<string, string>): Storage {
  const m = new Map(Object.entries(init));
  return {
    get length() {
      return m.size;
    },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, String(v)),
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear(),
  };
}

describe('browser settings saved before the rename to Tagzon (v0.21)', () => {
  it('move from technician.* to tagzon.*, without overwriting newer values', () => {
    const s = memoryStorage({ 'technician.locale': 'sv', 'technician.loopQueue': '[{"id":1}]', 'technician.theme': 'dark', 'tagzon.theme': 'light', other: 'x' });
    expect(migrateLegacyStorage(s)).toBe(2);
    expect(s.getItem('tagzon.locale')).toBe('sv');
    expect(s.getItem('tagzon.loopQueue')).toBe('[{"id":1}]');
    expect(s.getItem('tagzon.theme')).toBe('light');
    expect(s.getItem('technician.locale')).toBeNull();
    expect(s.getItem('technician.theme')).toBeNull();
    expect(s.getItem('other')).toBe('x');
    expect(migrateLegacyStorage(s)).toBe(0);
  });

  it('does nothing without storage', () => {
    expect(migrateLegacyStorage(undefined)).toBe(0);
  });
});
