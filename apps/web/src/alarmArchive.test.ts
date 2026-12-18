import { describe, expect, it } from 'vitest';
import type { User } from '@technician/api-contract';
import { ApiRequestError, archiveQueryString } from './api/client';
import { createAlarmArchive } from './api/mock/alarmArchive';
import { alarmArchiveEn } from './i18n/alarmArchive.en';
import { alarmArchiveSv } from './i18n/alarmArchive.sv';

const tech: User = { id: 'u2', username: 'tech', displayName: 'Tech One', role: 'technician', locale: 'en' };
const admin: User = { ...tech, id: 'u1', username: 'admin', displayName: 'Admin', role: 'admin' };

function mock(user: User) {
  return createAlarmArchive({
    needUser: () => user,
    needAdmin: () => {
      if (user.role !== 'admin') throw new ApiRequestError(403, 'forbidden', 'Admin role required');
      return user;
    },
    delay: async () => undefined,
    notFound: (w) => new ApiRequestError(404, 'not-found', `${w} not found`),
    nodeMappings: async () => [{ key: 'tag:Level_Raw', label: 'Level_Raw', nodeId: 'ns=3;s="Level_Raw"', datatype: 'Int', online: true }],
    samples: async () => [],
  }).api;
}

describe('v0.16 alarm tree and archive (web)', () => {
  it('encodes the archive query like the trend query', () => {
    expect(archiveQueryString({ keys: ['db:"A".b', 'tag:X'], from: '2026-01-01T00:00:00Z', to: '2026-01-02T00:00:00Z', process: 'mean_600' })).toBe(
      '?keys=db%3A%22A%22.b,tag%3AX&from=2026-01-01T00%3A00%3A00Z&to=2026-01-02T00%3A00%3A00Z&process=mean_600',
    );
  });

  it('demo tree: areas aggregate their points; acknowledging an area leaves nothing active', async () => {
    const api = mock(tech);
    const t = await api.alarmTree('m1');
    expect(t.nodes.filter((n) => n.kind === 'area').map((n) => n.path)).toEqual(['Line 2', 'Line 2 / Conveyor', 'Line 2 / Tank']);
    expect(t.summary.points).toBe(4);
    const top = t.nodes[0]!;
    expect(top.counts!.points).toBe(4);
    const after = await api.ackAlarms('m1', { nodeIds: [top.id] });
    expect(after.summary.active).toBe(0);
  });

  it('only admins disable without an end time; shelved points count as disabled', async () => {
    const t = await mock(tech).alarmTree('m1');
    const point = t.nodes.find((n) => n.kind === 'point')!;
    await expect(mock(tech).enableAlarms('m1', { nodeIds: [point.id], enabled: false })).rejects.toMatchObject({ status: 403 });
    const api = mock(admin);
    const shelved = await api.enableAlarms('m1', { nodeIds: [(await api.alarmTree('m1')).nodes.find((n) => n.kind === 'point')!.id], enabled: false, until: new Date(Date.now() + 3600_000).toISOString() });
    expect(shelved.summary.disabled).toBe(1);
  });

  it('adds archived values and reports the ones it skipped', async () => {
    const api = mock(admin);
    const r = await api.addArchivePvs('m2', { keys: ['tag:Level_Raw', 'tag:Unknown'] });
    expect(r.added.map((p) => p.key)).toEqual(['tag:Level_Raw']);
    expect(r.skipped).toEqual([{ key: 'tag:Unknown', reason: 'not-mapped' }]);
    await expect(mock(tech).addArchivePvs('m2', { keys: ['tag:Level_Raw'] })).rejects.toMatchObject({ status: 403 });
  });

  it('has an English text for every Swedish key', () => {
    expect(Object.keys(alarmArchiveEn).sort()).toEqual(Object.keys(alarmArchiveSv).sort());
  });
});
