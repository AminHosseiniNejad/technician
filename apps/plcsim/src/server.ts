/**
 * S7-1500-shaped OPC UA server for development and CI. Never used against a real plant.
 *
 * - Sessions only over SignAndEncrypt (Basic256Sha256, Aes128_Sha256_RsaOaep); no anonymous login, one user
 *   "tagzon-ro". A None channel is accepted for GetEndpoints (certificate discovery) only.
 * - Namespace "http://www.siemens.com/simatic-s7-opcua" registered at index 3 (a placeholder for the
 *   OPC UA DI namespace takes index 2, as on a real CPU).
 * - Every variable is CurrentRead only, except the names listed in `writable` (to test the gateway's warning).
 * - v0.12: with `writeUser`, a second user ("tagzon-rw") may write the keys it lists; the read user may not
 *   (role permissions: AuthenticatedUser reads, Operator writes). Written values stay until the simulated program
 *   changes them, as on a real CPU.
 * - "Tagzon_Checksum"."Standard" / "Safety" (Array[0..7] of Byte, v0.6 drift check) serve fixed checksums;
 *   setChecksum() simulates a download (tests), checksumChangeAfterS changes it once after N seconds (demos).
 * - Alarms (motor fault, low level) are raised from the Server object as AlarmConditionType events,
 *   module faults as DeviceFailureEventType ("diagnostic") events.
 */
import { X509Certificate } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OPCUAServer, type ServerSession } from 'node-opcua-server';
import { OPCUACertificateManager } from 'node-opcua-certificate-manager';
import { DataType, MessageSecurityMode, SecurityPolicy, StatusCodes, UserTokenType, Variant, VariantArrayType, WellKnownRoles, coerceNodeId, resolveNodeId } from 'node-opcua-client';
import type { UAVariable, UAObject } from 'node-opcua-address-space-base';
import { S7_NAMESPACE_URI, buildVariables, loadFixtureModel, type SimType, type SimVariable } from './model.js';
import { ProcessSim, TICK_MS, type SimEvent, type Value } from './simulation.js';
import { startS7Sim, startWebApiSim, type S7Sim, type WebApiSim } from './protocols.js';

const here = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_PKI_DIR = resolve(here, '../.pki');
export const SIM_USER = 'tagzon-ro';
export const SIM_WRITE_USER = 'tagzon-rw';
/** With `writeUser`, the simulator also serves "Tagzon_Write".Enable (tools/plc/Tagzon_Write.scl), false at start. */
export const WRITE_ENABLE_KEY = 'db:Tagzon_Write.Enable';
/** OPC UA PermissionType bits (Part 3): Browse, ReadRolePermissions, Read, Write. */
const PERM = { browse: 0x1, readRolePermissions: 0x2, read: 0x20, write: 0x40 } as const;

/** Checksum DB of the v0.6 drift check (tools/plc/Tagzon_Checksum.scl) and the simulator's fixed values. */
export const CHECKSUM_KEYS = { standard: 'db:Tagzon_Checksum.Standard', safety: 'db:Tagzon_Checksum.Safety' } as const;
export const DEFAULT_CHECKSUM = { standard: '3fa1c27e9b4d0856', safety: '7c0e5a19d2b4f863' } as const;
/** What PLCSIM_CHECKSUM_CHANGE_AFTER_S switches the standard checksum to (a "download" of a changed program). */
export const CHANGED_STANDARD_CHECKSUM = '91d04be2c7a35f18';

const HEX16 = /^[0-9a-f]{16}$/i;
const hexBytes = (hex: string) => Uint8Array.from(hex.match(/../g)!.map((h) => parseInt(h, 16)));

export interface PlcSimOptions {
  port?: number;
  password?: string;
  /** Tag names / xref keys / node identifiers made CurrentRead|CurrentWrite. */
  writable?: string[];
  /** v0.12: a separate write user that may write these keys (and nobody else may). */
  writeUser?: { name?: string; password: string; keys: string[] };
  /** Max monitored items per subscription (Bad_TooManyMonitoredItems above it). */
  maxItems?: number;
  pkiDir?: string;
  seed?: number;
  fixtureDir?: string;
  /** Tick period in ms (default 100). */
  tickMs?: number;
  /** Initial checksums (16 hex digits each); default DEFAULT_CHECKSUM. */
  checksum?: { standard?: string; safety?: string };
  /** Change the standard checksum to CHANGED_STANDARD_CHECKSUM once after this many seconds (manual demos). */
  checksumChangeAfterS?: number;
  /** v0.8: also serve the S7-1500 Web API (HTTPS, same certificate) on this port (0 = random). */
  webApiPort?: number;
  /** Web API user also gets write_value (to test the gateway warning). */
  webApiWritePermission?: boolean;
  /** v0.8: also serve S7comm (ISO-on-TCP) on this port (0 = random; a real CPU uses 102). */
  s7Port?: number;
}

export interface PlcSim {
  endpointUrl: string;
  port: number;
  user: string;
  thumbprint: string;
  subject: string;
  notAfter: string;
  variables: SimVariable[];
  /** Web API simulator (when webApiPort was given): https://localhost:<port>. */
  webApi?: WebApiSim;
  /** S7comm simulator (when s7Port was given): s7://127.0.0.1:<port>?rack=0&slot=1. */
  s7?: S7Sim;
  /** Current simulated value by xref key. */
  value(key: string): Value | undefined;
  /** The write user's name, when `writeUser` was given. */
  writeUser?: string;
  /** Set a value as the PLC program would (tests: e.g. switch the write enable bit). */
  set(key: string, value: Value): void;
  /** Current checksums as hex. */
  checksum(): { standard: string; safety: string };
  /**
   * Simulate a download: the CPU's checksum changes (hex, 16 digits; "0000000000000000" = partial download).
   * Omitted safety keeps the current safety checksum.
   */
  setChecksum(standardHex: string, safetyHex?: string): void;
  stop(): Promise<void>;
}

const DT: Record<SimType, DataType> = {
  Bool: DataType.Boolean,
  Int: DataType.Int16,
  DInt: DataType.Int32,
  Real: DataType.Float,
  Word: DataType.UInt16,
  ByteArray: DataType.Byte,
};

export async function startPlcSim(opts: PlcSimOptions = {}): Promise<PlcSim> {
  const password = opts.password ?? 'demo-readonly';
  const pkiDir = opts.pkiDir ?? DEFAULT_PKI_DIR;
  mkdirSync(pkiDir, { recursive: true });
  const writable = new Set((opts.writable ?? []).map((s) => s.trim()).filter(Boolean));
  const writeUser = opts.writeUser ? { name: opts.writeUser.name ?? SIM_WRITE_USER, password: opts.writeUser.password, keys: new Set(opts.writeUser.keys) } : undefined;
  const operatorRole = resolveNodeId(WellKnownRoles.Operator);
  const authenticatedRole = resolveNodeId(WellKnownRoles.AuthenticatedUser);
  const model = loadFixtureModel(opts.fixtureDir);
  const variables = buildVariables(model);
  if (opts.writeUser)
    variables.push({
      key: WRITE_ENABLE_KEY,
      identifier: '"Tagzon_Write"."Enable"',
      path: ['Tagzon_Write', 'Enable'],
      folder: 'DataBlocksGlobal',
      type: 'Bool',
      initial: false,
      comment: 'Writing from Tagzon allowed (set by the PLC program, e.g. a key switch)',
    });

  const serverCertificateManager = new OPCUACertificateManager({
    rootFolder: pkiDir,
    // dev/CI simulator: accept any client certificate (a real CPU needs it trusted in TIA)
    automaticallyAcceptUnknownCertificate: true,
  });
  await serverCertificateManager.initialize();

  const server = new OPCUAServer({
    port: opts.port ?? 4840,
    serverCertificateManager,
    // None is listed only so clients can fetch the endpoints/certificate (GetEndpoints) over an unsecured
    // channel, as on a real CPU; isValidUser refuses every session that is not on a SignAndEncrypt channel.
    securityModes: [MessageSecurityMode.None, MessageSecurityMode.SignAndEncrypt],
    securityPolicies: [SecurityPolicy.None, SecurityPolicy.Basic256Sha256, SecurityPolicy.Aes128_Sha256_RsaOaep],
    allowAnonymous: false,
    allowUnsecurePassword: false,
    userTokenTypes: [UserTokenType.UserName],
    userManager: {
      isValidUser(this: ServerSession, u: string, p: string) {
        const mode = this.channelSecurity?.securityMode ?? this.channel?.securityMode;
        if (mode !== MessageSecurityMode.SignAndEncrypt) return false;
        return (u === SIM_USER && p === password) || (!!writeUser && u === writeUser.name && p === writeUser.password);
      },
      getUserRoles(u: string) {
        return writeUser && u === writeUser.name ? [authenticatedRole, operatorRole] : [authenticatedRole];
      },
    },
    buildInfo: { productName: 'Tagzon plcsim (S7-1500 shaped)', manufacturerName: 'Tagzon dev', softwareVersion: '0.3.0' },
    serverInfo: { applicationUri: 'urn:technician:plcsim', productUri: 'urn:technician:plcsim' },
    serverCapabilities: opts.maxItems ? { maxMonitoredItemsPerSubscription: opts.maxItems } : undefined,
  });
  await server.initialize();

  const addressSpace = server.engine.addressSpace!;
  // Index 2 is the OPC UA DI namespace on a real CPU; register a placeholder so ours lands on 3.
  if (addressSpace.getNamespaceArray().length < 3) addressSpace.registerNamespace('http://opcfoundation.org/UA/DI/');
  const ns = addressSpace.registerNamespace(S7_NAMESPACE_URI);
  const nsIndex = ns.index;
  const nid = (identifier: string) => coerceNodeId(`ns=${nsIndex};s=${identifier}`);

  const plc = ns.addFolder(addressSpace.rootFolder.objects, { browseName: 'PLC_1', nodeId: nid('PLC') });
  const folders = new Map<string, UAObject>();
  for (const f of ['DataBlocksGlobal', 'DataBlocksInstance', 'Inputs', 'Outputs', 'Memory']) {
    folders.set(f, ns.addFolder(plc, { browseName: f, nodeId: nid(f) }));
  }

  // "Motor_Run", "tag:Motor_Run", "Plant_Data.Level", "db:Plant_Data.Level" or `"Plant_Data"."Level"`
  const isWritable = (v: SimVariable) => writable.has(v.key) || writable.has(v.identifier) || writable.has(v.path.join('.'));

  const sim = new ProcessSim(opts.seed ?? 1, variables.filter((v) => v.type !== 'ByteArray').map((v) => [v.key, v.initial] as [string, Value]));
  const checksum = { standard: DEFAULT_CHECKSUM.standard as string, safety: DEFAULT_CHECKSUM.safety as string };
  for (const k of ['standard', 'safety'] as const) {
    const h = opts.checksum?.[k];
    if (h !== undefined) {
      if (!HEX16.test(h)) throw new Error(`checksum.${k} must be 16 hex digits`);
      checksum[k] = h.toLowerCase();
    }
  }
  /** Byte array value of a ByteArray variable (checksum keys get the checksum, others zeros). */
  const bytesOf = (v: SimVariable) => {
    if (v.key === CHECKSUM_KEYS.standard) return hexBytes(checksum.standard);
    if (v.key === CHECKSUM_KEYS.safety) return hexBytes(checksum.safety);
    return new Uint8Array(v.length ?? 1);
  };
  const variantOf = (v: SimVariable, value: Value) =>
    v.type === 'ByteArray'
      ? new Variant({ dataType: DataType.Byte, arrayType: VariantArrayType.Array, value: bytesOf(v) })
      : new Variant({ dataType: DT[v.type], value });
  const nodes = new Map<string, { v: SimVariable; node: UAVariable }>();
  const containers = new Map<string, UAObject>();
  for (const v of variables) {
    let parent = folders.get(v.folder)!;
    for (let i = 0; i < v.path.length - 1; i++) {
      const id = v.path.slice(0, i + 1).map((s) => `"${s}"`).join('.');
      let c = containers.get(id);
      if (!c) {
        c = ns.addObject({ ...(i === 0 ? { organizedBy: parent } : { componentOf: parent }), browseName: v.path[i], nodeId: nid(id) });
        containers.set(id, c);
      }
      parent = c;
    }
    const forWriter = !!writeUser?.keys.has(v.key);
    const access = isWritable(v) || forWriter ? 'CurrentRead | CurrentWrite' : 'CurrentRead';
    const node = ns.addVariable({
      ...(v.path.length === 1 ? { organizedBy: parent } : { componentOf: parent }),
      browseName: v.path[v.path.length - 1],
      nodeId: nid(v.identifier),
      dataType: DT[v.type],
      ...(v.type === 'ByteArray' ? { valueRank: 1, arrayDimensions: [v.length ?? 1] } : {}),
      accessLevel: access,
      userAccessLevel: access,
      ...(forWriter && !isWritable(v)
        ? {
            rolePermissions: [
              { roleId: authenticatedRole, permissions: PERM.browse | PERM.readRolePermissions | PERM.read },
              { roleId: operatorRole, permissions: PERM.browse | PERM.readRolePermissions | PERM.read | PERM.write },
            ],
          }
        : {}),
      minimumSamplingInterval: TICK_MS,
      description: v.comment,
      value: variantOf(v, v.initial),
    });
    nodes.set(v.key, { v, node });
  }
  // a client write lands in the simulated program's memory, so the next tick keeps it
  for (const [key, { v, node }] of nodes) {
    if (v.type === 'ByteArray' || !(isWritable(v) || writeUser?.keys.has(key))) continue;
    node.on('value_changed', (dv) => {
      const val = dv.value?.value;
      if (typeof val === 'boolean' || typeof val === 'number') sim.values.set(key, val);
    });
  }

  // ---- events
  const server_ = addressSpace.rootFolder.objects.server;
  const alarmType = addressSpace.findEventType('AlarmConditionType')!;
  const diagType = addressSpace.findEventType('DeviceFailureEventType')!;
  /** Other protocol faces that want the events (the Web API alarm list and diagnostic buffer). */
  const eventSinks: ((e: SimEvent) => void)[] = [];
  const raise = (e: SimEvent) => {
    const src = nodes.get(`tag:${e.source}`)?.node;
    const text = e.active ? e.text : `${e.text} (cleared)`;
    const common = {
      sourceNode: { dataType: DataType.NodeId, value: src?.nodeId ?? plc.nodeId },
      sourceName: { dataType: DataType.String, value: e.source },
      message: { dataType: DataType.LocalizedText, value: { text, locale: 'en' } },
      severity: { dataType: DataType.UInt16, value: e.severity },
    };
    if (e.kind === 'alarm') {
      server_.raiseEvent(alarmType, {
        ...common,
        conditionName: { dataType: DataType.String, value: e.id },
        'activeState.id': { dataType: DataType.Boolean, value: e.active },
        activeState: { dataType: DataType.LocalizedText, value: { text: e.active ? 'Active' : 'Inactive' } },
        retain: { dataType: DataType.Boolean, value: e.active },
      } as never);
    } else {
      server_.raiseEvent(diagType, common as never);
    }
  };

  const push = () => {
    const now = new Date();
    for (const [key, { v, node }] of nodes) {
      if (v.type === 'ByteArray') continue;
      const value = sim.values.get(key);
      if (value === undefined) continue;
      const cur = node.readValue().value.value;
      const next = v.type === 'Bool' ? value === true : Number(value);
      if (cur === next) continue;
      node.setValueFromSource(new Variant({ dataType: DT[v.type], value: next }), StatusCodes.Good, now);
    }
  };
  push();
  const timer = setInterval(() => {
    for (const e of sim.step()) {
      raise(e);
      for (const sink of eventSinks) sink(e);
    }
    push();
  }, opts.tickMs ?? TICK_MS);
  timer.unref?.();

  const setChecksum = (standardHex: string, safetyHex?: string) => {
    if (!HEX16.test(standardHex) || (safetyHex !== undefined && !HEX16.test(safetyHex))) throw new Error('checksums must be 16 hex digits');
    checksum.standard = standardHex.toLowerCase();
    if (safetyHex !== undefined) checksum.safety = safetyHex.toLowerCase();
    const now = new Date();
    for (const key of [CHECKSUM_KEYS.standard, CHECKSUM_KEYS.safety]) {
      const n = nodes.get(key);
      if (n) n.node.setValueFromSource(variantOf(n.v, 0), StatusCodes.Good, now);
    }
  };
  let changeTimer: NodeJS.Timeout | undefined;
  if (opts.checksumChangeAfterS !== undefined && opts.checksumChangeAfterS >= 0) {
    changeTimer = setTimeout(() => setChecksum(CHANGED_STANDARD_CHECKSUM), opts.checksumChangeAfterS * 1000);
    changeTimer.unref?.();
  }

  await server.start();
  const endpointUrl = server.getEndpointUrl().replace(/\/\/[^:/]+:/, '//localhost:');
  const certPem = readFileSync(server.certificateFile, 'utf8');
  const x509 = new X509Certificate(certPem);

  const deps = {
    model,
    value: (key: string) => sim.values.get(key),
    bytes: (key: string) => (key === CHECKSUM_KEYS.standard ? checksum.standard : key === CHECKSUM_KEYS.safety ? checksum.safety : undefined),
    set: (key: string, value: boolean | number) => {
      sim.values.set(key, value);
      push();
    },
  };
  const webApi =
    opts.webApiPort !== undefined
      ? await startWebApiSim(deps, {
          port: opts.webApiPort,
          cert: certPem,
          key: readFileSync(server.privateKeyFile, 'utf8'),
          user: SIM_USER,
          password,
          writePermission: opts.webApiWritePermission,
          ...(writeUser ? { writeUser: { name: writeUser.name, password: writeUser.password, keys: writeUser.keys, enableKey: WRITE_ENABLE_KEY } } : {}),
        })
      : undefined;
  if (webApi) eventSinks.push((e) => webApi.pushEvent(e));
  const s7 = opts.s7Port !== undefined ? await startS7Sim(deps, { port: opts.s7Port }) : undefined;

  return {
    endpointUrl,
    port: server.endpoints[0]?.port ?? opts.port ?? 4840,
    user: SIM_USER,
    thumbprint: x509.fingerprint.replace(/:/g, '').toLowerCase(),
    subject: x509.subject.replace(/\n/g, ', '),
    notAfter: new Date(x509.validTo).toISOString(),
    variables,
    webApi,
    s7,
    value: (key) => sim.values.get(key),
    writeUser: writeUser?.name,
    set(key, value) {
      sim.values.set(key, value);
      push();
    },
    checksum: () => ({ ...checksum }),
    setChecksum,
    async stop() {
      clearInterval(timer);
      if (changeTimer) clearTimeout(changeTimer);
      await webApi?.stop();
      await s7?.stop();
      await server.shutdown(0);
      await serverCertificateManager.dispose();
    },
  };
}
