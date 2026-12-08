import { describe, expect, it } from 'vitest';
import type { Machine, User, UserWithStatus } from '@technician/api-contract';
import { ApiRequestError } from '../client';
import { buildProgram } from './program';
import { createR0 } from './r0';

function setup(role: User['role'] = 'admin') {
  const me: User = { id: 'u1', username: 'admin', displayName: 'Admin (demo)', role, locale: 'sv' };
  const models = { 'm1-v1': buildProgram(1), 'm1-v2': buildProgram(2) } as const;
  const users: Record<string, { password: string; user: UserWithStatus }> = {
    admin: { password: 'adminadmin', user: { ...me, disabled: false, createdAt: '' } },
  };
  return createR0({
    users,
    machines: [{ id: 'm1' }, { id: 'm2' }] as Machine[],
    needUser: () => me,
    needAdmin: () => me,
    currentUser: () => me,
    publicUser: (u) => u,
    delay: async () => {},
    notFound: (w) => new ApiRequestError(404, 'not-found', w),
    latestVersionId: (mid) => (mid === 'm1' ? 'm1-v2' : undefined),
    versionMachine: (vid) => (vid.startsWith('m1') ? 'm1' : undefined),
    model: (vid) => models[vid as keyof typeof models],
    hashOf: (s) => {
      let h = 7;
      for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 1_000_000_007;
      return String(h).padStart(64, '0');
    },
  }).api;
}

describe('mock logbook (R0 behaviour)', () => {
  it('seeds a safety fault, a fix linked to a network, an open handover and a conflict', async () => {
    const api = setup();
    const all = await api.listLogbook('m1');
    expect(all.length).toBeGreaterThanOrEqual(6);
    expect(all.some((e) => e.type === 'fault' && e.safety)).toBe(true);
    const fix = all.find((e) => e.type === 'fix')!;
    expect(fix.links.some((l) => l.kind === 'network')).toBe(true);
    // FB10 changed between version 1 and 2: the fix written on version 1 warns.
    expect(fix.changedSince).toContain('FB10');
    expect((await api.listOpenEntries()).some((e) => e.type === 'handover')).toBe(true);
    const revs = await Promise.all(all.map((e) => api.entryRevisions(e.id)));
    expect(revs.some((r) => r.some((x) => x.conflict))).toBe(true);
    // Newest first.
    expect([...all].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)).map((e) => e.id)).toEqual(all.map((e) => e.id));
  });

  it('PUT is idempotent and flags parallel edits', async () => {
    const api = setup();
    const id = '0c6d6a43-5d3c-4f0b-9b8a-3f4f0d1f2a11';
    const created = await api.saveEntry(id, { machineId: 'm1', type: 'note', title: 'Hello' });
    expect(created.revision).toBe(1);
    expect((await api.saveEntry(id, { machineId: 'm1', type: 'note', title: 'Hello' })).revision).toBe(1);
    const r2 = await api.saveEntry(id, { machineId: 'm1', type: 'note', title: 'Hello 2', baseRevision: 1 });
    expect(r2).toMatchObject({ revision: 2 });
    expect(r2.conflict).toBeUndefined();
    const r3 = await api.saveEntry(id, { machineId: 'm1', type: 'note', title: 'Hello 3', baseRevision: 1 });
    expect(r3).toMatchObject({ revision: 3, conflict: true });
    expect((await api.entryRevisions(id)).map((r) => r.conflict)).toEqual([false, false, true]);
  });

  it('filters by linked block including its networks, and counts links per block', async () => {
    const api = setup();
    const linked = await api.listLogbook('m1', { linked: 'FB10' });
    expect(linked.length).toBeGreaterThanOrEqual(2);
    const counts = await api.logbookLinkCounts('m1-v2');
    expect(counts.FB10).toBe(linked.length);
  });

  it('handover acknowledgement, audit chain verifies', async () => {
    const api = setup();
    const h = (await api.listOpenEntries()).find((e) => e.type === 'handover' && e.acknowledgements.length === 0)!;
    const acked = await api.acknowledgeEntry(h.id);
    expect(acked.acknowledgements.map((a) => a.userName)).toContain('Admin (demo)');
    const v = await api.verifyAudit();
    expect(v.ok).toBe(true);
    const page = await api.listAudit({ limit: 5 });
    expect(page).toHaveLength(5);
    expect(page[0]!.seq).toBe(v.events);
    const older = await api.listAudit({ limit: 5, before: page[4]!.seq });
    expect(older[0]!.seq).toBe(page[4]!.seq - 1);
  });
});
