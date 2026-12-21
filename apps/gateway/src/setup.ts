/**
 * v0.13 first-run setup from the browser. An admin creates a pairing code in Tagzon (Online → Settings → Pair
 * a gateway); on the gateway PC, the local page http://127.0.0.1:8088/ takes the pairing text, redeems it for a
 * fresh gateway token and then asks for the PLC passwords (and, only if wanted, the write user). Everything is kept
 * in <dataDir>/gateway.json on this PC: the PLC passwords never pass through the browser's server or Tagzon.
 *
 * GATEWAY_ID / GATEWAY_TOKEN (env or GATEWAY_CONFIG) still work and win: then the page shows the gateway as
 * "configured by settings" and offers no setup.
 */
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import type { GatewayPairResult, OnlineProtocol } from '@tagzon/api-contract';
import type { WriterConfig } from './opcua/writer.js';
import { makeUplink, type Uplink, type UplinkResponse } from './uplink.js';

export const SETUP_FILE = 'gateway.json';

/** What the first-run page saved on this PC. */
export interface SavedSetup {
  apiUrl: string;
  gatewayId: string;
  gatewayToken: string;
  protocol: OnlineProtocol;
  endpointUrl: string;
  username?: string;
  opcuaPassword?: string;
  plcPassword?: string;
  write?: WriterConfig;
  pairedAt: string;
  /** False between pairing and saving the passwords: the gateway does not start yet. */
  configured: boolean;
}

export function readSetup(dataDir: string): SavedSetup | undefined {
  const p = join(dataDir, SETUP_FILE);
  if (!existsSync(p)) return undefined;
  try {
    const s = JSON.parse(readFileSync(p, 'utf8')) as SavedSetup;
    return s && typeof s.gatewayId === 'string' && typeof s.gatewayToken === 'string' ? s : undefined;
  } catch {
    return undefined;
  }
}

/** Written whole (temp file + rename), readable by this user only where the file system allows it. */
export function saveSetup(dataDir: string, s: SavedSetup): void {
  const p = join(dataDir, SETUP_FILE);
  writeFileSync(`${p}.tmp`, JSON.stringify(s, null, 2), { mode: 0o600 });
  renameSync(`${p}.tmp`, p);
  try {
    chmodSync(p, 0o600);
  } catch {
    /* Windows: protect the data folder with its ACL instead */
  }
}

const PAIR_TEXT = /^tpair1\.([A-Za-z0-9_-]+)\.(tpc_[A-Za-z0-9_-]{27})$/;

/** The web app's pairing text: tpair1.<base64url of the Tagzon address>.<code>. */
export function encodePairing(apiUrl: string, code: string): string {
  return `tpair1.${Buffer.from(apiUrl, 'utf8').toString('base64url')}.${code}`;
}

/** Pairing text, or address + code typed separately. Throws a plain-language error. */
export function parsePairing(text: string, apiUrl?: string): { apiUrl: string; code: string } {
  const t = text.replace(/\s+/g, '');
  const m = PAIR_TEXT.exec(t);
  let url = apiUrl?.trim() ?? '';
  let code = t;
  if (m) {
    url = Buffer.from(m[1]!, 'base64url').toString('utf8');
    code = m[2]!;
  }
  if (!/^tpc_[A-Za-z0-9_-]{27}$/.test(code)) throw new Error('This is not a pairing code: copy it again from LogiPulse (Online → Settings → Pair a gateway)');
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error('The LogiPulse address is missing or not a web address');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('The LogiPulse address must start with https://');
  return { apiUrl: u.origin + u.pathname.replace(/\/+$/, ''), code };
}

/** Redeem the code at Tagzon. Returns the new token and what the PLC connection is. */
export async function redeemPairing(apiUrl: string, code: string, gatewayVersion: string, post: Uplink = makeUplink({}), unreachableHint = ''): Promise<GatewayPairResult> {
  let res: UplinkResponse;
  try {
    res = await post(`${apiUrl}/api/gateway/pair`, JSON.stringify({ code, host: hostname(), gatewayVersion }), { 'content-type': 'application/json' }, 15_000);
  } catch (e) {
    throw new Error(`LogiPulse cannot be reached at ${apiUrl} (${(e as Error).message})${unreachableHint}`);
  }
  const body = (await res.json().catch(() => ({}))) as Partial<GatewayPairResult> & { message?: string };
  if (!res.ok) throw new Error(body.message ?? `LogiPulse refused the pairing (HTTP ${res.status})`);
  if (!body.gatewayId || !body.gatewayToken || !body.protocol) throw new Error('Unexpected answer from LogiPulse');
  return body as GatewayPairResult;
}

// ---------------------------------------------------------------- the page's state machine

export type SetupMode = 'managed' | 'unpaired' | 'needs-passwords' | 'ready';

export interface SetupState {
  mode: SetupMode;
  apiUrl?: string;
  gatewayId?: string;
  protocol?: OnlineProtocol;
  endpointUrl?: string;
  username?: string;
  pairedAt?: string;
  hasOpcuaPassword?: boolean;
  hasPlcPassword?: boolean;
  write?: { enabled: boolean; username?: string; hasPassword: boolean; keys: string[] };
  /** A running gateway is paired again only while its local stop switch is on. */
  canPairAgain: boolean;
}

export interface FinishInput {
  opcuaPassword?: string;
  plcPassword?: string;
  write?: { enabled?: boolean; username?: string; password?: string; keys?: string };
}

export class SetupController {
  private saved: SavedSetup | undefined;

  constructor(
    private readonly dataDir: string,
    /** GATEWAY_ID / GATEWAY_TOKEN set by env or GATEWAY_CONFIG: the page shows them, no setup. */
    private readonly managed: boolean,
    private readonly gatewayVersion: string,
    /** Called when a complete setup is saved: (re)start the gateway with it. */
    private readonly onReady: (s: SavedSetup) => Promise<void>,
    private readonly isStoppedLocally: () => boolean = () => false,
    /** v0.22: the same connection as the sync (proxy, CA), and a hint when Tagzon cannot be reached. */
    private readonly post: Uplink = makeUplink({}),
    private readonly unreachableHint = '',
  ) {
    this.saved = readSetup(dataDir);
  }

  ready(): boolean {
    return this.managed || !!this.saved?.configured;
  }

  state(): SetupState {
    const s = this.saved;
    const mode: SetupMode = this.managed ? 'managed' : !s ? 'unpaired' : s.configured ? 'ready' : 'needs-passwords';
    return {
      mode,
      ...(s && !this.managed
        ? {
            apiUrl: s.apiUrl,
            gatewayId: s.gatewayId,
            protocol: s.protocol,
            endpointUrl: s.endpointUrl,
            username: s.username,
            pairedAt: s.pairedAt,
            hasOpcuaPassword: !!s.opcuaPassword,
            hasPlcPassword: !!s.plcPassword,
            write: { enabled: !!s.write?.enabled, username: s.write?.username, hasPassword: !!s.write?.password, keys: s.write?.keys ?? [] },
          }
        : {}),
      canPairAgain: !this.managed && (mode !== 'ready' || this.isStoppedLocally()),
    };
  }

  /**
   * `fromLauncher` (v0.14): the code came from GATEWAY_PAIRING, i.e. someone at this PC started the gateway with a
   * start file from Tagzon. That is a local, deliberate act, so it may replace a running pairing (e.g. after the
   * machine was removed and added again); the local page still needs "Stop sending" first.
   */
  async pair(text: string, apiUrl?: string, opts: { fromLauncher?: boolean } = {}): Promise<SetupState> {
    if (this.managed) throw new Error('This gateway is configured by its settings (GATEWAY_ID / GATEWAY_TOKEN); remove them to pair here');
    if (this.saved?.configured && !this.isStoppedLocally() && !opts.fromLauncher) throw new Error('Press "Stop sending" first: pairing again replaces the running connection');
    const p = parsePairing(text, apiUrl);
    const r = await redeemPairing(p.apiUrl, p.code, this.gatewayVersion, this.post, this.unreachableHint);
    // same connection paired again: keep the passwords typed before; another machine starts clean
    const keep = this.saved && this.saved.gatewayId === r.gatewayId && this.saved.protocol === r.protocol ? this.saved : undefined;
    this.saved = {
      apiUrl: p.apiUrl,
      gatewayId: r.gatewayId,
      gatewayToken: r.gatewayToken,
      protocol: r.protocol,
      endpointUrl: r.endpointUrl,
      username: r.username,
      opcuaPassword: keep?.opcuaPassword,
      plcPassword: keep?.plcPassword,
      write: keep?.write,
      pairedAt: new Date().toISOString(),
      configured: false,
    };
    saveSetup(this.dataDir, this.saved);
    // S7comm has no login: nothing more to ask
    if (r.protocol === 's7') return this.finish({});
    return this.state();
  }

  /** Save the PLC passwords (empty = keep the saved one) and start. */
  async finish(input: FinishInput): Promise<SetupState> {
    if (this.managed || !this.saved) throw new Error('Pair the gateway first');
    const s = { ...this.saved };
    const str = (v: unknown) => (typeof v === 'string' && v.length ? v.slice(0, 200) : undefined);
    if (s.protocol === 'opcua') s.opcuaPassword = str(input.opcuaPassword) ?? s.opcuaPassword;
    if (s.protocol === 'webapi') s.plcPassword = str(input.plcPassword) ?? s.plcPassword;
    if (s.protocol === 'opcua' && !s.opcuaPassword) throw new Error('The OPC UA password of the read-only user is needed');
    if (s.protocol === 'webapi' && !s.plcPassword) throw new Error('The Web API password of the read-only user is needed');
    const w = input.write;
    if (s.protocol === 'opcua' && w) {
      const enabled = w.enabled === true;
      const username = str(w.username?.trim()) ?? s.write?.username;
      const password = str(w.password) ?? s.write?.password;
      if (enabled && (!username || !password)) throw new Error('Writing needs its own PLC user and password (not the read-only user)');
      if (enabled && username === s.username) throw new Error('The write user must be another PLC user than the read-only user');
      const keys = (w.keys ?? '').split(/[\s,]+/).map((k) => k.trim()).filter((k) => /^(tag|db):\S+$/.test(k));
      s.write = { enabled, username, password, keys };
    }
    if (s.protocol !== 'opcua') s.write = undefined;
    s.configured = true;
    saveSetup(this.dataDir, s);
    this.saved = s;
    await this.onReady(s);
    return this.state();
  }
}
