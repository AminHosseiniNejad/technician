/**
 * R0 single sign-on: the full OIDC code flow against an in-process fake identity provider (discovery, JWKS, token
 * endpoint), with real RS256 signatures. Covers role mapping, re-mapping on the next login, refusal of a forged or
 * replayed login, and that a local account is never taken over.
 */
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createUser } from '../src/auth.js';
import { loadConfig } from '../src/config.js';
import { openDb, type Db } from '../src/db.js';

const ISSUER = 'https://sso.test/realms/plant';

class FakeIdp {
  key = generateKeyPairSync('rsa', { modulusLength: 2048 });
  other = generateKeyPairSync('rsa', { modulusLength: 2048 });
  /** code -> what the token endpoint returns */
  codes = new Map<string, { claims: Record<string, unknown>; challenge: string; signWith?: KeyObject }>();
  lastAuth?: URL;

  jwt(claims: Record<string, unknown>, key: KeyObject = this.key.privateKey) {
    const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'k1', typ: 'JWT' })).toString('base64url');
    const p = Buffer.from(JSON.stringify(claims)).toString('base64url');
    return `${h}.${p}.${sign('sha256', Buffer.from(`${h}.${p}`), key).toString('base64url')}`;
  }

  /** Simulates the user logging in at the IdP: returns the callback query the browser would bring back. */
  authorize(authUrl: string, claims: Record<string, unknown>, signWith?: KeyObject) {
    const u = new URL(authUrl);
    this.lastAuth = u;
    const code = `code-${this.codes.size + 1}`;
    const now = Math.floor(Date.now() / 1000);
    this.codes.set(code, {
      claims: { iss: ISSUER, aud: 'technician', iat: now, exp: now + 300, nonce: u.searchParams.get('nonce'), ...claims },
      challenge: u.searchParams.get('code_challenge')!,
      signWith,
    });
    return `code=${code}&state=${u.searchParams.get('state')}`;
  }

  fetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      return json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/auth`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/certs` });
    }
    if (url === `${ISSUER}/certs`) return json({ keys: [{ ...this.key.publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' }] });
    if (url === `${ISSUER}/token`) {
      const body = new URLSearchParams(String(init?.body));
      const c = this.codes.get(body.get('code') ?? '');
      this.codes.delete(body.get('code') ?? '');
      if (!c) return json({ error: 'invalid_grant' }, 400);
      if (createHash('sha256').update(body.get('code_verifier') ?? '').digest('base64url') !== c.challenge) return json({ error: 'invalid_grant' }, 400);
      if ((init?.headers as Record<string, string>).authorization !== `Basic ${Buffer.from('technician:s3cret').toString('base64')}`) return json({ error: 'invalid_client' }, 401);
      return json({ id_token: this.jwt(c.claims, c.signWith), access_token: 'x', token_type: 'Bearer' });
    }
    return json({ error: 'not found' }, 404);
  };
}

describe('OIDC single sign-on', () => {
  const idp = new FakeIdp();
  let app: FastifyInstance;
  let db: Db;
  let dataDir: string;

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tech-oidc-'));
    const config = {
      ...loadConfig({
        TECHNICIAN_OIDC_ISSUER: ISSUER,
        TECHNICIAN_OIDC_CLIENT_ID: 'technician',
        TECHNICIAN_OIDC_CLIENT_SECRET: 's3cret',
        TECHNICIAN_OIDC_ROLE_CLAIM: 'realm_access.roles',
        TECHNICIAN_OIDC_USER_ROLE: 'technician-user',
        TECHNICIAN_OIDC_LABEL: 'Plant login',
        PUBLIC_BASE_URL: 'https://technician.test',
      }),
      dataDir,
    };
    db = await openDb({ dataDir, inMemory: true });
    await createUser(db, { username: 'admin', displayName: 'Admin', role: 'admin', password: 'admin-pass-123' });
    app = await buildApp(config, db, { logger: false, fetchImpl: idp.fetch });
  });
  afterAll(async () => {
    await app.close();
    await db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const start = async (returnTo = '/machines') => {
    const r = await app.inject({ method: 'GET', url: `/api/public/auth/oidc/start?returnTo=${encodeURIComponent(returnTo)}` });
    expect(r.statusCode).toBe(302);
    return r.headers.location as string;
  };
  const callback = (q: string) => app.inject({ method: 'GET', url: `/api/public/auth/oidc/callback?${q}` });
  const me = (cookie: string) => app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
  const cookieOf = (r: Awaited<ReturnType<typeof callback>>) => `tsid=${r.cookies.find((c) => c.name === 'tsid')!.value}`;

  it('offers SSO on the login page and sends the browser to the IdP with PKCE', async () => {
    const m = await app.inject({ method: 'GET', url: '/api/public/auth/methods' });
    expect(m.json()).toEqual({ local: true, sso: { label: 'Plant login', startUrl: '/api/public/auth/oidc/start' } });
    const u = new URL(await start());
    expect(u.origin + u.pathname).toBe(`${ISSUER}/auth`);
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('redirect_uri')).toBe('https://technician.test/api/public/auth/oidc/callback');
    expect(u.searchParams.get('client_id')).toBe('technician');
  });

  it('creates a technician on first login, maps the admin role, and re-maps the role on the next login', async () => {
    const r = await callback(idp.authorize(await start('/machines'), { sub: 'u-1', preferred_username: 'kim', name: 'Kim Service', realm_access: { roles: ['technician-user'] } }));
    expect(r.statusCode).toBe(302);
    expect(r.headers.location).toBe('/machines');
    const u = (await me(cookieOf(r))).json();
    expect(u).toMatchObject({ username: 'kim', displayName: 'Kim Service', role: 'technician' });

    const r2 = await callback(idp.authorize(await start(), { sub: 'u-1', preferred_username: 'kim', name: 'Kim Service', realm_access: { roles: ['technician-admin'] } }));
    expect((await me(cookieOf(r2))).json()).toMatchObject({ id: u.id, role: 'admin' });
    // the IdP owns username, role and password
    const p = await app.inject({ method: 'PATCH', url: `/api/users/${u.id}`, headers: { cookie: cookieOf(r2) }, payload: { password: 'new-password-123' } });
    expect(p.statusCode).toBe(409);
    // and the SSO user has no usable local password
    const l = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'kim', password: 'sso' } });
    expect(l.statusCode).toBe(401);
  });

  it('refuses users without a Technician role, forged tokens, replayed state and a takeover of a local account', async () => {
    const noRole = await callback(idp.authorize(await start(), { sub: 'u-2', preferred_username: 'guest', realm_access: { roles: ['other-app'] } }));
    expect(noRole.headers.location).toMatch(/^\/login\?sso_error=.*no%20Technician%20role/);
    expect(noRole.cookies.find((c) => c.name === 'tsid')).toBeUndefined();

    const forged = await callback(idp.authorize(await start(), { sub: 'u-3', preferred_username: 'eve', realm_access: { roles: ['technician-admin'] } }, idp.other.privateKey));
    expect(forged.headers.location).toMatch(/signature/);

    const q = idp.authorize(await start(), { sub: 'u-4', preferred_username: 'lee', realm_access: { roles: ['technician-user'] } });
    expect((await callback(q)).headers.location).toBe('/machines');
    expect((await callback(q)).headers.location).toMatch(/expired%20or%20was%20already%20used/);

    const takeover = await callback(idp.authorize(await start(), { sub: 'u-5', preferred_username: 'admin', realm_access: { roles: ['technician-admin'] } }));
    expect(takeover.headers.location).toMatch(/local%20Technician%20user/);

    const evil = await app.inject({ method: 'GET', url: '/api/public/auth/oidc/start?returnTo=//evil.example' });
    const st = new URL(evil.headers.location as string).searchParams.get('state');
    const back = await callback(idp.authorize(evil.headers.location as string, { sub: 'u-4', preferred_username: 'lee', realm_access: { roles: ['technician-user'] } }));
    expect(st).toBeTruthy();
    expect(back.headers.location).toBe('/'); // open redirect refused

    const audit = await db.query<{ action: string }>("SELECT action FROM audit_events WHERE action LIKE 'auth.login%'");
    expect(audit.rows.filter((a) => a.action === 'auth.login-failed').length).toBeGreaterThanOrEqual(4);
  });
});
