import { describe, expect, it } from 'vitest';
import { canAskDeletion } from './machines/lifecycleUtil';
import { machineLifecycleEn } from './i18n/machineLifecycle.en';
import { machineLifecycleSv } from './i18n/machineLifecycle.sv';

describe('machine deletion checks', () => {
  const ok = { exportRequired: true, exportSha: 'a'.repeat(64), saved: true, reason: 'Scrapped after the fire', typed: 'Press 1', name: 'Press 1' };

  it('needs the typed name, a reason and a saved export', () => {
    expect(canAskDeletion(ok)).toBe(true);
    expect(canAskDeletion({ ...ok, typed: 'Press' })).toBe(false);
    expect(canAskDeletion({ ...ok, typed: ' Press 1 ' })).toBe(true);
    expect(canAskDeletion({ ...ok, reason: 'too short' })).toBe(false);
    expect(canAskDeletion({ ...ok, saved: false })).toBe(false);
    expect(canAskDeletion({ ...ok, exportSha: undefined })).toBe(false);
    expect(canAskDeletion({ ...ok, exportSha: 'not-a-hash' })).toBe(false);
  });

  it('needs no export when the machine has no protected records', () => {
    expect(canAskDeletion({ ...ok, exportRequired: false, exportSha: undefined, saved: false })).toBe(true);
  });

  it('has every string in both languages with the same placeholders', () => {
    expect(Object.keys(machineLifecycleEn).sort()).toEqual(Object.keys(machineLifecycleSv).sort());
    const vars = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join(',');
    for (const k of Object.keys(machineLifecycleSv) as (keyof typeof machineLifecycleSv)[]) expect(vars(machineLifecycleEn[k]), k).toBe(vars(machineLifecycleSv[k]));
  });
});
