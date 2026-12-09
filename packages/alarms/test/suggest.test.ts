import { describe, expect, it } from 'vitest';
import { suggestStates } from '../src/index.js';

describe('suggestStates', () => {
  it('suggests run, mode and operator tags from names and comments (en/sv/de)', () => {
    const s = suggestStates([
      { key: 'tag:Line_Run', label: 'Line_Run', comment: 'Linje i drift' },
      { key: 'tag:Produktion', label: 'Produktion' },
      { key: 'tag:Betriebsart', label: 'Betriebsart', comment: 'Automatik / Hand' },
      { key: 'tag:Mode_Sel', label: 'Mode_Sel' },
      { key: 'tag:Lage', label: 'Läge_Manuell' },
      { key: 'tag:EStop', label: 'EStop', comment: 'Nödstopp, öppnande kontakt' },
      { key: 'tag:NH1', label: 'NH1', comment: 'Not-Halt Kreis 1' },
      { key: 'tag:Door_Closed', label: 'Door_Closed' },
      { key: 'tag:Lucka2', label: 'Lucka2_Stängd' },
      { key: 'tag:Tuer', label: 'Schutztür_zu' },
      { key: 'tag:Level_Raw', label: 'Level_Raw', comment: 'Tank level raw value' },
    ]);
    const role = (k: string) => s.find((x) => x.key === k)?.role;
    expect(role('tag:Line_Run')).toBe('run');
    expect(role('tag:Produktion')).toBe('run');
    expect(role('tag:Betriebsart')).toBe('mode');
    expect(role('tag:Mode_Sel')).toBe('mode');
    expect(role('tag:Lage')).toBe('mode');
    expect(role('tag:EStop')).toBe('operator');
    expect(role('tag:NH1')).toBe('operator');
    expect(role('tag:Door_Closed')).toBe('operator');
    expect(role('tag:Lucka2')).toBe('operator');
    expect(role('tag:Tuer')).toBe('operator');
    expect(role('tag:Level_Raw')).toBeUndefined();
    expect(s.find((x) => x.key === 'tag:NH1')!.reason).toMatch(/^Comment mentions "not halt"/);
    expect(s.map((x) => x.role)).toEqual([...s.map((x) => x.role)].sort((a, b) => ['run', 'mode', 'operator'].indexOf(a) - ['run', 'mode', 'operator'].indexOf(b)));
  });
});
