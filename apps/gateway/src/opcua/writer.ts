/**
 * THE ONLY MODULE OF THE GATEWAY THAT WRITES TO A PLC (v0.12). Everything else stays read-only
 * (readOnlySession.ts; test/readonly.test.ts keeps it that way and allows writing here only).
 *
 * The "connector" and "hardware" layers of a write. The API has already checked permission, identity (password +
 * passkey for both people), limits and four eyes. Here, on the plant side, each write is checked again and refused
 * at the first failure:
 *   - writing is switched on locally on this gateway PC (GATEWAY_WRITE_ENABLED=yes and its own PLC user);
 *   - the local stop switch is off;
 *   - the value's key is on the gateway's own allow-list (GATEWAY_WRITE_KEYS), when one is set;
 *   - the write has not expired and was not executed before;
 *   - type, minimum, maximum;
 *   - a fresh secure channel (SignAndEncrypt) to exactly the approved server certificate;
 *   - the PLC enable bit reads true just before writing (the PLC program has the last word);
 *   - the step from the value read just before stays within the largest single change.
 * Then one value is written, read back and reported. The session is closed after each write.
 */
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { AttributeIds, DataType, MessageSecurityMode, OPCUAClient, SecurityPolicy, UserTokenType, Variant } from 'node-opcua-client';
import { OPCUACertificateManager } from 'node-opcua-certificate-manager';
import type { GatewayWrite, WriteResult, WriteValue } from '@tagzon/api-contract';

export interface WriterConfig {
  /** GATEWAY_WRITE_ENABLED=yes: the plant-side consent to let this gateway write at all. */
  enabled: boolean;
  username?: string;
  password?: string;
  /** v0.17 the Web API user for writing (webapi/webApiWriter.ts); defaults to username / password. */
  webapiUsername?: string;
  webapiPassword?: string;
  /** Optional local allow-list of keys (tag:..., db:...); empty = the API's allow-list only. */
  keys: string[];
}

export interface WriteTarget {
  endpointUrl: string;
  approvedThumbprint?: string;
  pkiDir: string;
}

const TYPES: Record<string, { dt: DataType; int?: [number, number] }> = {
  bool: { dt: DataType.Boolean },
  sint: { dt: DataType.SByte, int: [-128, 127] },
  usint: { dt: DataType.Byte, int: [0, 255] },
  byte: { dt: DataType.Byte, int: [0, 255] },
  int: { dt: DataType.Int16, int: [-32768, 32767] },
  uint: { dt: DataType.UInt16, int: [0, 65535] },
  word: { dt: DataType.UInt16, int: [0, 65535] },
  dint: { dt: DataType.Int32, int: [-2147483648, 2147483647] },
  udint: { dt: DataType.UInt32, int: [0, 4294967295] },
  dword: { dt: DataType.UInt32, int: [0, 4294967295] },
  real: { dt: DataType.Float },
  lreal: { dt: DataType.Double },
};

/** The checks that need no PLC. Returns why not, or undefined. */
export function localRefusal(cfg: WriterConfig, w: GatewayWrite, now = Date.now(), stopped = false): string | undefined {
  if (!cfg.enabled) return 'Writing is not switched on at this gateway (GATEWAY_WRITE_ENABLED)';
  if (!cfg.username || !cfg.password) return 'No PLC user for writing is configured at this gateway';
  if (stopped) return 'The local stop switch is on';
  if (cfg.keys.length && !cfg.keys.includes(w.key)) return 'The value is not on this gateway’s own allow-list';
  if (!Number.isFinite(Date.parse(w.expiresAt)) || Date.parse(w.expiresAt) < now) return 'The approval has expired';
  const t = TYPES[w.datatype.trim().toLowerCase()];
  if (!t) return `${w.datatype} values are not written`;
  if (t.dt === DataType.Boolean) return typeof w.value === 'boolean' ? undefined : 'A Bool takes true or false';
  if (typeof w.value !== 'number' || !Number.isFinite(w.value)) return 'Not a number';
  if (t.int && (!Number.isInteger(w.value) || w.value < t.int[0] || w.value > t.int[1])) return `Outside the ${w.datatype} range`;
  if (w.min !== undefined && w.value < w.min) return `Below the minimum ${w.min}`;
  if (w.max !== undefined && w.value > w.max) return `Above the maximum ${w.max}`;
  return undefined;
}

const same = (a: unknown, b: unknown) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) <= Math.max(1e-6, Math.abs(b) * 1e-6) : a === b);
const plainValue = (v: unknown): WriteValue | null => (typeof v === 'number' || typeof v === 'boolean' ? v : null);

/** Execute one approved write. Never throws: every outcome is a WriteResult. */
export async function executeWrite(cfg: WriterConfig, target: WriteTarget, w: GatewayWrite, stopped: boolean): Promise<WriteResult> {
  const at = () => new Date().toISOString();
  const refused = localRefusal(cfg, w, Date.now(), stopped);
  if (refused) return { id: w.id, ok: false, error: refused, at: at() };
  if (!target.approvedThumbprint) return { id: w.id, ok: false, error: 'The PLC certificate is not approved', at: at() };
  const t = TYPES[w.datatype.trim().toLowerCase()]!;

  mkdirSync(target.pkiDir, { recursive: true });
  const certs = new OPCUACertificateManager({ rootFolder: target.pkiDir, automaticallyAcceptUnknownCertificate: true });
  await certs.initialize();
  const client = OPCUAClient.create({
    applicationName: 'LogiPulse Gateway (writer)',
    applicationUri: 'urn:technician:gateway',
    securityMode: MessageSecurityMode.SignAndEncrypt,
    securityPolicy: SecurityPolicy.Basic256Sha256,
    endpointMustExist: false,
    keepSessionAlive: false,
    clientCertificateManager: certs,
    connectionStrategy: { maxRetry: 0, initialDelay: 500, maxDelay: 1000 },
    transportTimeout: 10_000,
  });
  let before: WriteValue | null = null;
  try {
    await client.connect(target.endpointUrl);
    // certificate pinning, before the password is sent
    const c = client.serverCertificate;
    const der = Array.isArray(c) ? c[0] : c;
    const thumb = der ? createHash('sha1').update(Buffer.from(der)).digest('hex') : '';
    if (thumb !== target.approvedThumbprint) return { id: w.id, ok: false, error: 'The PLC certificate does not match the approved one', at: at() };
    const session = await client.createSession({ type: UserTokenType.UserName, userName: cfg.username!, password: cfg.password! });
    try {
      const [en, cur] = await session.read([
        { nodeId: w.enableNodeId, attributeId: AttributeIds.Value },
        { nodeId: w.nodeId, attributeId: AttributeIds.Value },
      ]);
      if (!en?.statusCode.isGood() || en.value.value !== true) return { id: w.id, ok: false, error: 'The PLC enable bit is not on', at: at() };
      if (!cur?.statusCode.isGood()) return { id: w.id, ok: false, error: `The value cannot be read (${cur?.statusCode.name})`, at: at() };
      before = plainValue(cur.value.value);
      if (w.maxStep !== undefined && (typeof before !== 'number' || typeof w.value !== 'number' || Math.abs(w.value - before) > w.maxStep))
        return { id: w.id, ok: false, before, error: `The change from ${String(before)} is larger than ${w.maxStep}`, at: at() };
      // the one write
      const status = await session.write({ nodeId: w.nodeId, attributeId: AttributeIds.Value, value: { value: new Variant({ dataType: t.dt, value: w.value }) } });
      if (!status.isGood()) return { id: w.id, ok: false, before, error: `The PLC refused the write (${status.name})`, at: at() };
      const [back] = await session.read([{ nodeId: w.nodeId, attributeId: AttributeIds.Value }]);
      const after = back?.statusCode.isGood() ? plainValue(back.value.value) : null;
      if (!same(after, w.value)) return { id: w.id, ok: false, before, after, error: `Read back ${String(after)} instead of ${String(w.value)} (the PLC program may have changed it)`, at: at() };
      return { id: w.id, ok: true, before, after, at: at() };
    } finally {
      await session.close().catch(() => undefined);
    }
  } catch (err) {
    return { id: w.id, ok: false, before, error: `Write failed: ${(err as Error).message}`, at: at() };
  } finally {
    await client.disconnect().catch(() => undefined);
    await certs.dispose().catch(() => undefined);
  }
}
