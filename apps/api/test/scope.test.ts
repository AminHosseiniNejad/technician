/**
 * R1 scoped access: users limited to sites / machines see nothing else (404 as if it did not exist, lists filtered,
 * cross-machine exports refused); the viewer role is read-only.
 */
import { randomUUID } from 'node:crypto';
import type { Machine } from '@technician/api-contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup, teardown, type Ctx } from './onlineHelpers.js';

describe('scoped access and the viewer role', () => {
  let ctx: Ctx;
  let machineB = '';
  let versionA = '';
  let techB = '';
  let viewerA = '';
  let entryA = '';

  const login = async (username: string, password: string) => {
    const r = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
    expect(r.statusCode, r.body).toBe(200);
    return `tsid=${r.cookies.find((x) => x.name === 'tsid')!.value}`;
  };
  const get = (url: string, cookie: string) => ctx.app.inject({ url, headers: { cookie } });

  beforeAll(async () => {
    ctx = await setup('tech-scope-');
    versionA = ((await get(`/api/machines/${ctx.machineId}/versions`, ctx.admin)).json() as { id: string }[])[0]!.id;
    const b = await ctx.app.inject({ method: 'POST', url: '/api/machines', headers: { cookie: ctx.admin }, payload: { name: 'Filler B', site: 'Plant B' } });
    expect(b.statusCode, b.body).toBe(201);
    machineB = b.json().id;
    const mk = async (payload: object) => {
      const r = await ctx.app.inject({ method: 'POST', url: '/api/users', headers: { cookie: ctx.admin }, payload });
      expect(r.statusCode, r.body).toBe(201);
      return r.json();
    };
    const tb = await mk({ username: 'tech-b', displayName: 'Tech B', role: 'technician', password: 'tech-b-pass-1', scope: { sites: ['plant b'], machines: [] } });
    expect(tb.scope).toEqual({ sites: ['plant b'], machines: [] });
    await mk({ username: 'viewer-a', displayName: 'Viewer A', role: 'viewer', password: 'viewer-pass-1', scope: { sites: [], machines: [ctx.machineId] } });
    techB = await login('tech-b', 'tech-b-pass-1');
    viewerA = await login('viewer-a', 'viewer-pass-1');
    entryA = randomUUID();
    const e = await ctx.app.inject({ method: 'PUT', url: `/api/logbook/entries/${entryA}`, headers: { cookie: ctx.admin }, payload: { machineId: ctx.machineId, type: 'fault', title: 'Pump trips on start', body: 'x', status: 'open' } });
    expect(e.statusCode, e.body).toBe(201);
  });
  afterAll(() => teardown(ctx));

  it('lists and objects outside the scope do not exist for the user', async () => {
    const list = (await get('/api/machines', techB)).json() as Machine[];
    expect(list.map((m) => m.id)).toEqual([machineB]);
    expect((await get(`/api/machines/${ctx.machineId}`, techB)).statusCode).toBe(404);
    expect((await get(`/api/versions/${versionA}/blocks`, techB)).statusCode).toBe(404);
    expect((await get(`/api/versions/${versionA}/blocks`, ctx.tech)).statusCode).toBe(200); // the 404 above is the scope
    expect((await get(`/api/logbook/entries/${entryA}`, techB)).statusCode).toBe(404);
    expect((await get('/api/logbook/open', techB)).body).not.toContain('Pump trips');
    expect((await get(`/api/machines/${machineB}`, techB)).statusCode).toBe(200);
    // writing into a machine outside the scope by creating an entry there
    const sneak = await ctx.app.inject({ method: 'PUT', url: `/api/logbook/entries/${randomUUID()}`, headers: { cookie: techB }, payload: { machineId: ctx.machineId, type: 'note', title: 'x', body: 'x', status: 'open' } });
    expect(sneak.statusCode).toBe(404);
    // cross-machine exports
    expect((await get('/api/export', techB)).statusCode).toBe(403);
    const lc = (await get('/api/lifecycle', techB)).json() as { items: { machineId: string }[] };
    expect(lc.items.every((i) => i.machineId === machineB)).toBe(true);
    // the unscoped technician still sees everything
    expect(((await get('/api/machines', ctx.tech)).json() as Machine[]).length).toBe(2);
  });

  it('the viewer reads its machine and cannot change anything', async () => {
    expect((await get(`/api/machines/${ctx.machineId}`, viewerA)).statusCode).toBe(200);
    expect((await get(`/api/logbook/entries/${entryA}`, viewerA)).statusCode).toBe(200);
    expect((await get(`/api/machines/${machineB}`, viewerA)).statusCode).toBe(404);
    const w = await ctx.app.inject({ method: 'PUT', url: `/api/logbook/entries/${randomUUID()}`, headers: { cookie: viewerA }, payload: { machineId: ctx.machineId, type: 'note', title: 'x', body: 'x', status: 'open' } });
    expect(w.statusCode).toBe(403);
    expect((await ctx.app.inject({ method: 'PATCH', url: '/api/auth/me', headers: { cookie: viewerA }, payload: { locale: 'en' } })).statusCode).toBe(200);
    expect((await ctx.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: viewerA } })).statusCode).toBe(204);
  });

  it('admins change scopes; an empty scope means all machines', async () => {
    const users = (await get('/api/users', ctx.admin)).json() as { id: string; username: string; scope: { sites: string[] } }[];
    const tb = users.find((u) => u.username === 'tech-b')!;
    expect(tb.scope.sites).toEqual(['plant b']);
    const r = await ctx.app.inject({ method: 'PATCH', url: `/api/users/${tb.id}`, headers: { cookie: ctx.admin }, payload: { scope: { sites: [], machines: [] } } });
    expect(r.statusCode, r.body).toBe(200);
    expect(((await get('/api/machines', techB)).json() as Machine[]).length).toBe(2);
    expect((await ctx.app.inject({ method: 'PATCH', url: `/api/users/${tb.id}`, headers: { cookie: ctx.admin }, payload: { scope: { machines: ['nope'] } } })).statusCode).toBe(400);
  });
});
