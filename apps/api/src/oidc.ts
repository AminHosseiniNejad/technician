/**
 * R0 single sign-on: OpenID Connect authorization code flow with PKCE, for Keycloak, Entra ID, Okta or any OIDC
 * provider. Local users keep working next to it (break-glass admin, small sites without an IdP).
 *
 * Configuration (all from the environment; SSO is off while TECHNICIAN_OIDC_ISSUER is empty):
 *   TECHNICIAN_OIDC_ISSUER         https://sso.example.com/realms/plant   (discovery: <issuer>/.well-known/openid-configuration)
 *   TECHNICIAN_OIDC_CLIENT_ID      technician
 *   TECHNICIAN_OIDC_CLIENT_SECRET  (confidential client; empty = public client with PKCE only)
 *   TECHNICIAN_OIDC_ROLE_CLAIM     roles      dotted path into the ID token, e.g. realm_access.roles (Keycloak realm
 *                                             roles) or resource_access.technician.roles (client roles)
 *   TECHNICIAN_OIDC_ADMIN_ROLE     technician-admin   -> Technician role "admin"
 *   TECHNICIAN_OIDC_USER_ROLE      technician-user    -> "technician"; empty = every authenticated user is a technician
 *   TECHNICIAN_OIDC_LABEL          Company login      (text of the button on the login page)
 *
 * The IdP is the source of truth for the role: it is set again on every SSO login. A local account with the same
 * username is never taken over (the login is refused). The ID token is verified here: RS256/PS256/ES256 signature
 * from the provider's JWKS, issuer, audience, expiry and the nonce of this login.
 */
import { createHash, createPublicKey, randomBytes, randomUUID, verify as cryptoVerify, type JsonWebKey, type KeyObject } from 'node:crypto';
import type { Role, User } from '@technician/api-contract';
import type { Db } from './db.js';
import { HttpError } from './errors.js';
import { toUser } from './auth.js';

export interface OidcConfig {
  issuer: string;
  clientId: string;
  clientSecret?: string;
  redirectUri: string;
  roleClaim: string;
  adminRole: string;
  userRole?: string;
  label: string;
  scopes: string;
}

export function oidcConfigFromEnv(env: NodeJS.ProcessEnv, publicBaseUrl: string): OidcConfig | undefined {
  const issuer = (env.TECHNICIAN_OIDC_ISSUER ?? '').trim().replace(/\/$/, '');
  if (!issuer) return undefined;
  const clientId = (env.TECHNICIAN_OIDC_CLIENT_ID ?? '').trim();
  if (!clientId) throw new Error('TECHNICIAN_OIDC_CLIENT_ID is required when TECHNICIAN_OIDC_ISSUER is set');
  return {
    issuer,
    clientId,
    clientSecret: env.TECHNICIAN_OIDC_CLIENT_SECRET || undefined,
    redirectUri: env.TECHNICIAN_OIDC_REDIRECT_URI || `${publicBaseUrl}/api/public/auth/oidc/callback`,
    roleClaim: env.TECHNICIAN_OIDC_ROLE_CLAIM || 'roles',
    adminRole: env.TECHNICIAN_OIDC_ADMIN_ROLE || 'technician-admin',
    userRole: env.TECHNICIAN_OIDC_USER_ROLE || undefined,
    label: env.TECHNICIAN_OIDC_LABEL || 'Single sign-on',
    scopes: env.TECHNICIAN_OIDC_SCOPES || 'openid profile email',
  };
}

interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  end_session_endpoint?: string;
}

const b64url = (b: Buffer) => b.toString('base64url');

export class OidcClient {
  private discovery?: { at: number; doc: Discovery };
  private keys?: { at: number; byKid: Map<string, KeyObject>; all: KeyObject[] };
  /** Pending logins by state: nonce, PKCE verifier, where to go afterwards. Single process; 10 minutes. */
  private pending = new Map<string, { nonce: string; verifier: string; returnTo: string; until: number }>();

  constructor(
    readonly config: OidcConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async getJson<T>(url: string, init?: RequestInit): Promise<T> {
    const r = await this.fetchImpl(url, { ...init, signal: AbortSignal.timeout(10_000) });
    const text = await r.text();
    if (!r.ok) throw new HttpError(502, 'sso-error', `Identity provider answered HTTP ${r.status} at ${new URL(url).pathname}`);
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new HttpError(502, 'sso-error', 'Identity provider sent invalid JSON');
    }
  }

  async meta(): Promise<Discovery> {
    if (this.discovery && Date.now() - this.discovery.at < 3600_000) return this.discovery.doc;
    const doc = await this.getJson<Discovery>(`${this.config.issuer}/.well-known/openid-configuration`);
    if (doc.issuer.replace(/\/$/, '') !== this.config.issuer) throw new HttpError(502, 'sso-error', `Discovery issuer ${doc.issuer} does not match ${this.config.issuer}`);
    this.discovery = { at: Date.now(), doc };
    return doc;
  }

  private async jwks(force = false) {
    if (!force && this.keys && Date.now() - this.keys.at < 3600_000) return this.keys;
    const { keys } = await this.getJson<{ keys: (JsonWebKey & { kid?: string; use?: string })[] }>((await this.meta()).jwks_uri);
    const byKid = new Map<string, KeyObject>();
    const all: KeyObject[] = [];
    for (const k of keys ?? []) {
      if (k.use && k.use !== 'sig') continue;
      try {
        const key = createPublicKey({ key: k, format: 'jwk' });
        all.push(key);
        if (k.kid) byKid.set(k.kid, key);
      } catch {
        // unsupported key type: skip
      }
    }
    this.keys = { at: Date.now(), byKid, all };
    return this.keys;
  }

  /** URL to send the browser to. returnTo must be a path on this site. */
  async start(returnTo = '/'): Promise<string> {
    const m = await this.meta();
    const now = Date.now();
    for (const [k, v] of this.pending) if (v.until < now) this.pending.delete(k);
    if (this.pending.size > 10_000) throw new HttpError(429, 'too-many-attempts', 'Too many unfinished sign-ins');
    const state = b64url(randomBytes(24));
    const nonce = b64url(randomBytes(24));
    const verifier = b64url(randomBytes(32));
    const safeReturn = /^\/(?!\/)[^\s]*$/.test(returnTo) ? returnTo : '/';
    this.pending.set(state, { nonce, verifier, returnTo: safeReturn, until: now + 10 * 60_000 });
    const u = new URL(m.authorization_endpoint);
    u.search = new URLSearchParams({
      response_type: 'code',
      client_id: this.config.clientId,
      redirect_uri: this.config.redirectUri,
      scope: this.config.scopes,
      state,
      nonce,
      code_challenge: b64url(createHash('sha256').update(verifier).digest()),
      code_challenge_method: 'S256',
    }).toString();
    return u.toString();
  }

  /** Exchange the code, verify the ID token, return its claims and where to go next. */
  async finish(code: string, state: string): Promise<{ claims: Record<string, unknown>; returnTo: string }> {
    const p = this.pending.get(state);
    this.pending.delete(state);
    if (!p || p.until < Date.now()) throw new HttpError(400, 'sso-error', 'This sign-in expired or was already used; start again');
    const m = await this.meta();
    const body = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: this.config.redirectUri, client_id: this.config.clientId, code_verifier: p.verifier });
    const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
    if (this.config.clientSecret) headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(this.config.clientId)}:${encodeURIComponent(this.config.clientSecret)}`).toString('base64')}`;
    const tok = await this.getJson<{ id_token?: string }>(m.token_endpoint, { method: 'POST', headers, body });
    if (!tok.id_token) throw new HttpError(502, 'sso-error', 'Identity provider sent no ID token');
    const claims = await this.verifyIdToken(tok.id_token, p.nonce);
    return { claims, returnTo: p.returnTo };
  }

  async verifyIdToken(jwt: string, nonce: string): Promise<Record<string, unknown>> {
    const parts = jwt.split('.');
    if (parts.length !== 3) throw new HttpError(401, 'sso-error', 'ID token is not a JWT');
    const [h, pl, sig] = parts as [string, string, string];
    let header: { alg?: string; kid?: string };
    let claims: Record<string, unknown>;
    try {
      header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8'));
      claims = JSON.parse(Buffer.from(pl, 'base64url').toString('utf8'));
    } catch {
      throw new HttpError(401, 'sso-error', 'ID token cannot be read');
    }
    const alg = header.alg ?? '';
    const algs: Record<string, { hash: string; opts?: object }> = {
      RS256: { hash: 'sha256' },
      RS384: { hash: 'sha384' },
      RS512: { hash: 'sha512' },
      PS256: { hash: 'sha256', opts: { padding: 6 /* RSA_PKCS1_PSS_PADDING */, saltLength: 32 } },
      ES256: { hash: 'sha256', opts: { dsaEncoding: 'ieee-p1363' } },
      ES384: { hash: 'sha384', opts: { dsaEncoding: 'ieee-p1363' } },
    };
    const a = algs[alg];
    if (!a) throw new HttpError(401, 'sso-error', `ID token algorithm ${alg || '(none)'} is not accepted`);
    const data = Buffer.from(`${h}.${pl}`);
    const signature = Buffer.from(sig, 'base64url');
    const check = (keys: KeyObject[]) => keys.some((key) => {
      try {
        return cryptoVerify(a.hash, data, { key, ...(a.opts ?? {}) } as never, signature);
      } catch {
        return false;
      }
    });
    let ks = await this.jwks();
    let candidates = header.kid && ks.byKid.has(header.kid) ? [ks.byKid.get(header.kid)!] : ks.all;
    if (!check(candidates)) {
      // key rotation: fetch the key set once more
      ks = await this.jwks(true);
      candidates = header.kid && ks.byKid.has(header.kid) ? [ks.byKid.get(header.kid)!] : ks.all;
      if (!check(candidates)) throw new HttpError(401, 'sso-error', 'ID token signature is not valid');
    }
    const now = Math.floor(Date.now() / 1000);
    const aud = claims.aud;
    if (String(claims.iss ?? '').replace(/\/$/, '') !== this.config.issuer) throw new HttpError(401, 'sso-error', 'ID token issuer does not match');
    if (!(aud === this.config.clientId || (Array.isArray(aud) && aud.includes(this.config.clientId)))) throw new HttpError(401, 'sso-error', 'ID token is not for this client');
    if (Array.isArray(aud) && aud.length > 1 && claims.azp !== this.config.clientId) throw new HttpError(401, 'sso-error', 'ID token azp does not match');
    if (typeof claims.exp !== 'number' || claims.exp + 60 < now) throw new HttpError(401, 'sso-error', 'ID token has expired');
    if (typeof claims.iat === 'number' && claims.iat - 300 > now) throw new HttpError(401, 'sso-error', 'ID token is from the future (check the server clock)');
    if (claims.nonce !== nonce) throw new HttpError(401, 'sso-error', 'ID token nonce does not match this sign-in');
    if (typeof claims.sub !== 'string' || !claims.sub) throw new HttpError(401, 'sso-error', 'ID token has no subject');
    return claims;
  }
}

/** Value at a dotted path ("realm_access.roles"), as a string list. */
export function rolesFrom(claims: Record<string, unknown>, path: string): string[] {
  let v: unknown = claims;
  for (const part of path.split('.')) v = v && typeof v === 'object' ? (v as Record<string, unknown>)[part] : undefined;
  if (Array.isArray(v)) return v.map(String);
  if (typeof v === 'string') return v.split(/[\s,]+/).filter(Boolean);
  return [];
}

export function roleFor(config: OidcConfig, claims: Record<string, unknown>): Role | undefined {
  const roles = rolesFrom(claims, config.roleClaim);
  if (roles.includes(config.adminRole)) return 'admin';
  if (!config.userRole || roles.includes(config.userRole)) return 'technician';
  return undefined;
}

/** Find or create the Technician user for an SSO login and bring name and role up to date. */
export async function upsertSsoUser(db: Db, config: OidcConfig, claims: Record<string, unknown>): Promise<{ user: User; created: boolean; roleChanged: boolean }> {
  const role = roleFor(config, claims);
  if (!role) throw new HttpError(403, 'forbidden', `Your account has no Technician role at the identity provider (${config.userRole ?? config.adminRole})`);
  const subject = `${config.issuer}|${claims.sub as string}`;
  const preferred = String(claims.preferred_username ?? claims.email ?? claims.sub).slice(0, 100);
  const displayName = String(claims.name ?? preferred).slice(0, 200);
  const { rows } = await db.query<{ id: string; role: Role; disabled: boolean }>('SELECT id, role, disabled FROM users WHERE external_subject = $1', [subject]);
  if (rows[0]) {
    if (rows[0].disabled) throw new HttpError(403, 'forbidden', 'This account is disabled in Technician');
    const r = await db.query<Parameters<typeof toUser>[0]>('UPDATE users SET display_name = $1, role = $2 WHERE id = $3 RETURNING *', [displayName, role, rows[0].id]);
    return { user: toUser(r.rows[0]!), created: false, roleChanged: rows[0].role !== role };
  }
  const clash = await db.query('SELECT 1 FROM users WHERE lower(username) = lower($1)', [preferred]);
  if (clash.rows.length) throw new HttpError(409, 'conflict', `A local Technician user "${preferred}" already exists; an admin must rename or remove it before this person can sign in with SSO`);
  const id = randomUUID();
  const r = await db.query<Parameters<typeof toUser>[0]>(
    `INSERT INTO users (id, username, display_name, role, password_hash, auth_source, external_subject) VALUES ($1,$2,$3,$4,'sso','oidc',$5) RETURNING *`,
    [id, preferred, displayName, role, subject],
  );
  return { user: toUser(r.rows[0]!), created: true, roleChanged: false };
}
