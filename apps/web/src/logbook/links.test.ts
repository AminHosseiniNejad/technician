import { describe, expect, it } from 'vitest';
import type { LogbookEntry } from '@technician/api-contract';
import { blockLink, groupShift, linkPath, matchesFilter, needsAck, networkCounts, networkLink, xrefLink } from './links';

const entry = (over: Partial<LogbookEntry>): LogbookEntry => ({
  id: 'e',
  machineId: 'm1',
  type: 'fault',
  status: 'open',
  title: 'T',
  body: '',
  occurredAt: '2026-12-01T00:00:00Z',
  safety: false,
  links: [],
  revision: 1,
  authorName: 'A',
  createdAt: '',
  updatedAt: '',
  updatedByName: 'A',
  photos: [],
  acknowledgements: [],
  changedSince: [],
  ...over,
});

describe('link helpers', () => {
  const fb = { id: 'FB10', kind: 'FB' as const, number: 10, name: 'Motor_FB' };

  it('builds labels and refs for blocks, networks and operands', () => {
    expect(blockLink(fb, 'v2')).toEqual({ kind: 'block', ref: 'FB10', label: 'FB10 Motor_FB', versionId: 'v2' });
    expect(networkLink(fb, 3, 'v2')).toMatchObject({ kind: 'network', ref: 'FB10#3', label: 'FB10 Motor_FB · NW 3' });
    expect(xrefLink('tag:Motor1_Run', 'Motor1_Run (%Q4.0)', 'v2')).toMatchObject({ kind: 'tag', ref: 'tag:Motor1_Run' });
    expect(xrefLink('block:FC20', 'FC20', 'v2')).toMatchObject({ kind: 'block', ref: 'FC20' });
  });

  it('maps links to code tab paths', () => {
    expect(linkPath({ kind: 'network', ref: 'FB10#3', label: '' }, 'm1', 'v1')).toBe('/machines/m1/versions/v1/blocks/FB10#n3');
    expect(linkPath({ kind: 'block', ref: 'UDT:Recipe', label: '' }, 'm1', 'v1')).toBe('/machines/m1/versions/v1/blocks/UDT%3ARecipe');
    expect(linkPath({ kind: 'tag', ref: 'tag:Level_High', label: '' }, 'm1', 'v1')).toBe('/machines/m1/versions/v1/blocks?xref=tag%3ALevel_High');
    expect(linkPath({ kind: 'hardware', ref: 'hw6', label: '' }, 'm1', 'v1')).toBe('/machines/m1/versions/v1/hardware');
    expect(linkPath({ kind: 'block', ref: 'FB10', label: '' }, 'm1', undefined)).toBeUndefined();
    expect(linkPath({ kind: 'alarm', ref: 'a1', label: '' }, 'm1', 'v1')).toBeUndefined();
  });

  it('counts entries per network of a block, once per entry', () => {
    const es = [
      entry({ links: [{ kind: 'network', ref: 'FB10#2', label: '' }, { kind: 'network', ref: 'FB10#2', label: '' }] }),
      entry({ links: [{ kind: 'network', ref: 'FB10#2', label: '' }, { kind: 'network', ref: 'FB10#3', label: '' }] }),
      entry({ links: [{ kind: 'network', ref: 'FB100#2', label: '' }, { kind: 'block', ref: 'FB10', label: '' }] }),
    ];
    expect([...networkCounts(es, 'FB10')]).toEqual([
      [2, 2],
      [3, 1],
    ]);
  });

  it('filters like the server, linked matching block and its networks', () => {
    const e = entry({ type: 'fix', status: 'closed', title: 'Bytt kontaktor', links: [{ kind: 'network', ref: 'FB10#2', label: 'FB10 Motor_FB · NW 2' }] });
    expect(matchesFilter(e, { type: 'fix', status: 'closed' })).toBe(true);
    expect(matchesFilter(e, { type: 'fault' })).toBe(false);
    expect(matchesFilter(e, { linked: 'FB10' })).toBe(true);
    expect(matchesFilter(e, { linked: 'FB10#2' })).toBe(true);
    expect(matchesFilter(e, { linked: 'FB1' })).toBe(false);
    expect(matchesFilter(e, { q: 'KONTAKTOR' })).toBe(true);
    expect(matchesFilter(e, { q: 'motor_fb' })).toBe(true);
    expect(matchesFilter(e, { q: 'pump' })).toBe(false);
  });
});

describe('shift view', () => {
  const A = { id: 'user-a', name: 'A' };
  it('needs acknowledgement: handovers by others that I have not acknowledged', () => {
    expect(needsAck(entry({ type: 'handover', authorName: 'B' }), A)).toBe(true);
    expect(needsAck(entry({ type: 'handover', authorName: 'A' }), A)).toBe(false);
    expect(needsAck(entry({ type: 'handover', authorName: 'B', acknowledgements: [{ userName: 'A', at: '' }] }), A)).toBe(false);
    // Ids win over names: same display name, different user.
    expect(needsAck(entry({ type: 'handover', authorName: 'A', authorId: 'user-b' }), A)).toBe(true);
    expect(needsAck(entry({ type: 'handover', authorName: 'B', acknowledgements: [{ userId: 'user-c', userName: 'A', at: '' }] }), A)).toBe(true);
    expect(needsAck(entry({ type: 'fault', authorName: 'B' }), A)).toBe(false);
  });

  it('groups open entries by machine, handovers to acknowledge first', () => {
    const groups = groupShift(
      [
        entry({ id: 'f1', machineId: 'm1', occurredAt: '2026-12-08T10:00:00Z' }),
        entry({ id: 's1', machineId: 'm1', safety: true, occurredAt: '2026-12-01T00:00:00Z' }),
        entry({ id: 'h1', machineId: 'm1', type: 'handover', authorName: 'B', occurredAt: '2026-12-05T00:00:00Z' }),
        entry({ id: 'f2', machineId: 'm2', occurredAt: '2026-12-09T00:00:00Z' }),
        entry({ id: 'h2', machineId: 'm3', type: 'handover', authorName: 'B', occurredAt: '2026-11-01T00:00:00Z' }),
        entry({ id: 'c1', machineId: 'm4', status: 'closed' }),
      ],
      A,
    );
    expect(groups.map((g) => [g.machineId, g.toAck])).toEqual([
      ['m1', 1],
      ['m3', 1],
      ['m2', 0],
    ]);
    expect(groups[0]!.entries.map((e) => e.id)).toEqual(['h1', 's1', 'f1']);
  });
});
