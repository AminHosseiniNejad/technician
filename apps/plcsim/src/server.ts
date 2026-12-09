/**
 * S7-1500-shaped OPC UA server for development and CI. Never used against a real plant.
 *
 * - Sessions only over SignAndEncrypt (Basic256Sha256, Aes128_Sha256_RsaOaep); no anonymous login, one user
 *   "technician-ro". A None channel is accepted for GetEndpoints (certificate discovery) only.
 * - Namespace "http://www.siemens.com/simatic-s7-opcua" registered at index 3 (a placeholder for the
 *   OPC UA DI namespace takes index 2, as on a real CPU).
 * - Every variable is CurrentRead only, except the names listed in `writable` (to test the gateway's warning).
 * - Alarms (motor fault, low level) are raised from the Server object as AlarmConditionType events,
 *   module faults as DeviceFailureEventType ("diagnostic") events.
 */
import { X509Certificate } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OPCUAServer, type ServerSession } from 'node-opcua-server';
import { OPCUACertificateManager } from 'node-opcua-certificate-manager';
import { DataType, MessageSecurityMode, SecurityPolicy, StatusCodes, UserTokenType, Variant, coerceNodeId } from 'node-opcua-client';
import type { UAVariable, UAObject } from 'node-opcua-address-space-base';
import { S7_NAMESPACE_URI, buildVariables, loadFixtureModel, type SimType, type SimVariable } from './model.js';
import { ProcessSim, TICK_MS, type SimEvent, type Value } from './simulation.js';

const here = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_PKI_DIR = resolve(here, '../.pki');
export const SIM_USER = 'technician-ro';

export interface PlcSimOptions {
  port?: number;
  password?: string;
  /** Tag names / xref keys / node identifiers made CurrentRead|CurrentWrite. */
  writable?: string[];
  /** Max monitored items per subscription (Bad_TooManyMonitoredItems above it). */
  maxItems?: number;
  pkiDir?: string;
  seed?: number;
  fixtureDir?: string;
  /** Tick period in ms (default 100). */
  tickMs?: number;
}

export interface PlcSim {
  endpointUrl: string;
  port: number;
  user: string;
  thumbprint: string;
  subject: string;
  notAfter: string;
  variables: SimVariable[];
  /** Current simulated value by xref key. */
  value(key: string): Value | undefined;
  stop(): Promise<void>;
}

const DT: Record<SimType, DataType> = {
  Bool: DataType.Boolean,
  Int: DataType.Int16,
  DInt: DataType.Int32,
  Real: DataType.Float,
  Word: DataType.UInt16,
};

export async function startPlcSim(opts: PlcSimOptions = {}): Promise<PlcSim> {
  const password = opts.password ?? 'demo-readonly';
  const pkiDir = opts.pkiDir ?? DEFAULT_PKI_DIR;
  mkdirSync(pkiDir, { recursive: true });
  const writable = new Set((opts.writable ?? []).map((s) => s.trim()).filter(Boolean));
  const variables = buildVariables(loadFixtureModel(opts.fixtureDir));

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
        return mode === MessageSecurityMode.SignAndEncrypt && u === SIM_USER && p === password;
      },
    },
    buildInfo: { productName: 'Technician plcsim (S7-1500 shaped)', manufacturerName: 'Technician dev', softwareVersion: '0.3.0' },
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

  const sim = new ProcessSim(opts.seed ?? 1, variables.map((v) => [v.key, v.initial] as [string, Value]));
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
    const access = isWritable(v) ? 'CurrentRead | CurrentWrite' : 'CurrentRead';
    const node = ns.addVariable({
      ...(v.path.length === 1 ? { organizedBy: parent } : { componentOf: parent }),
      browseName: v.path[v.path.length - 1],
      nodeId: nid(v.identifier),
      dataType: DT[v.type],
      accessLevel: access,
      userAccessLevel: access,
      minimumSamplingInterval: TICK_MS,
      description: v.comment,
      value: new Variant({ dataType: DT[v.type], value: v.initial }),
    });
    nodes.set(v.key, { v, node });
  }

  // ---- events
  const server_ = addressSpace.rootFolder.objects.server;
  const alarmType = addressSpace.findEventType('AlarmConditionType')!;
  const diagType = addressSpace.findEventType('DeviceFailureEventType')!;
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
    for (const e of sim.step()) raise(e);
    push();
  }, opts.tickMs ?? TICK_MS);
  timer.unref?.();

  await server.start();
  const endpointUrl = server.getEndpointUrl().replace(/\/\/[^:/]+:/, '//localhost:');
  const certPem = readFileSync(server.certificateFile, 'utf8');
  const x509 = new X509Certificate(certPem);

  return {
    endpointUrl,
    port: server.endpoints[0]?.port ?? opts.port ?? 4840,
    user: SIM_USER,
    thumbprint: x509.fingerprint.replace(/:/g, '').toLowerCase(),
    subject: x509.subject.replace(/\n/g, ', '),
    notAfter: new Date(x509.validTo).toISOString(),
    variables,
    value: (key) => sim.values.get(key),
    async stop() {
      clearInterval(timer);
      await server.shutdown(0);
      await serverCertificateManager.dispose();
    },
  };
}
