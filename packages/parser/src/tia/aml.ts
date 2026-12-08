/**
 * AutomationML / CAx hardware export from TIA Portal (CAEX 2.15 or 3.0).
 *
 * CAEXFile > InstanceHierarchy > InternalElement tree: Device (station) >
 * Rack > DeviceItem (module) > DeviceItem (interface, submodule) ...
 * Facts live in <Attribute Name="..."><Value>..</Value></Attribute>:
 *   TypeIdentifier  "OrderNumber:6ES7 515-2AM02-0AB0/V2.9" | "System:Device.S71500" | "System:Rack..." | "GSD:..."
 *   FirmwareVersion, PositionNumber (slot), Address > {n} > StartAddress/Length/IoType,
 *   PnDeviceName / DeviceName (PROFINET name) on interfaces.
 * We are forgiving: elements we do not understand are walked through, never fatal.
 */
import { normalizeOrderNumber, type HardwareItem, type HardwareType } from '@technician/program-model';
import type { DecodedFile, ParseContext } from '../types.js';
import { kid, kidText, kids, parseXmlDocument, type XNode } from './simaticml.js';

interface WalkState {
  station?: string;
  rack?: number;
  parent?: HardwareItem;
}

export function parseAml(ctx: ParseContext, file: DecodedFile): void {
  const root = parseXmlDocument(ctx, file);
  if (!root) return;
  const caex = kid(root, 'CAEXFile');
  if (!caex) {
    ctx.diag({ severity: 'warning', code: 'no-caex', message: 'AML file has no CAEXFile root; skipped', file: file.path });
    return;
  }
  setToolVersionFromWriter(ctx, caex);
  const before = ctx.model.hardware.length;
  for (const ih of kids(caex, 'InstanceHierarchy')) {
    for (const ie of kids(ih, 'InternalElement')) walk(ctx, ie, {});
  }
  if (ctx.model.hardware.length === before) {
    ctx.diag({ severity: 'warning', code: 'no-hardware', message: 'No devices or modules found in AML file', file: file.path });
  }
}

/** AdditionalInformation > WriterHeader { WriterName "Totally Integrated Automation Portal", WriterVersion "18.0" }. */
function setToolVersionFromWriter(ctx: ParseContext, caex: XNode): void {
  if (ctx.model.source.toolVersion) return;
  for (const info of kids(caex, 'AdditionalInformation')) {
    const wh = kid(info, 'WriterHeader');
    const name = kidText(wh, 'WriterName') ?? '';
    const m = /^(\d+)/.exec(kidText(wh, 'WriterVersion') ?? '');
    if (/Totally Integrated Automation|TIA/i.test(name) && m) ctx.model.source.toolVersion = `TIA Portal V${m[1]}`;
  }
}

// ---------------------------------------------------------------- attributes

function attr(el: XNode, name: string): XNode | undefined {
  return kids(el, 'Attribute').find((a) => a.attrs.Name === name);
}

function attrValue(el: XNode | undefined, name: string): string | undefined {
  return el ? kidText(attr(el, name), 'Value') : undefined;
}

function intValue(el: XNode, name: string): number | undefined {
  const v = attrValue(el, name);
  return v !== undefined && /^-?\d+$/.test(v) ? Number(v) : undefined;
}

/** Last segment of the role class path, lower case: ".../Device" -> "device". */
function role(el: XNode): string {
  const path = kid(el, 'RoleRequirements')?.attrs.RefBaseRoleClassPath ?? kid(el, 'SupportedRoleClass')?.attrs.RefRoleClassPath ?? '';
  return path.split('/').pop()?.toLowerCase() ?? '';
}

interface Identity {
  isDevice: boolean;
  isRack: boolean;
  orderNumber?: string;
  firmware?: string;
}

function identify(el: XNode): Identity {
  const typeId = attrValue(el, 'TypeIdentifier') ?? '';
  const r = role(el);
  const id: Identity = {
    isDevice: r === 'device' || /^System:Device/i.test(typeId),
    isRack: r === 'rack' || /^System:Rack/i.test(typeId),
  };
  // "OrderNumber:6ES7 515-2AM02-0AB0/V2.9": the part after "/" is the firmware.
  const m = /^OrderNumber:\s*([^/]+?)\s*(?:\/\s*(\S+))?$/i.exec(typeId);
  const order = m?.[1] ?? attrValue(el, 'OrderNumber');
  if (order) id.orderNumber = normalizeOrderNumber(order);
  const fw = attrValue(el, 'FirmwareVersion') ?? m?.[2];
  if (fw) id.firmware = fw;
  return id;
}

const isItem = (id: Identity): boolean => id.isDevice || id.isRack || id.orderNumber !== undefined;

// ---------------------------------------------------------------- tree walk

function walk(ctx: ParseContext, el: XNode, state: WalkState): void {
  const id = identify(el);
  const children = kids(el, 'InternalElement');

  if (id.isRack) {
    // Racks are transparent: they only give the rack number to their modules.
    const rack = intValue(el, 'PositionNumber') ?? state.rack;
    for (const c of children) walk(ctx, c, { ...state, ...(rack !== undefined ? { rack } : {}) });
    return;
  }
  if (!isItem(id)) {
    for (const c of children) walk(ctx, c, state);
    return;
  }

  const item = buildItem(el, id, state);
  ctx.model.hardware.push(item);
  if (item.type === 'cpu' && !ctx.model.plc.cpuOrderNumber && item.orderNumber) {
    ctx.model.plc.cpuOrderNumber = item.orderNumber;
    if (item.firmware) ctx.model.plc.firmware = item.firmware;
    ctx.model.plc.name ??= item.name;
  }
  const next: WalkState = { station: item.station, parent: item };
  if (state.rack !== undefined && !id.isDevice) next.rack = state.rack;
  for (const c of children) walk(ctx, c, next);
}

function buildItem(el: XNode, id: Identity, state: WalkState): HardwareItem {
  const name = el.attrs.Name ?? '';
  const item: HardwareItem = {
    id: el.attrs.ID ?? `${state.parent?.id ?? ''}/${name}`,
    name,
    type: classifyHardware(id.orderNumber, name, id.isDevice),
  };
  if (id.orderNumber) item.orderNumber = id.orderNumber;
  if (id.firmware) item.firmware = id.firmware;
  const station = id.isDevice ? name : state.station;
  if (station) item.station = station;
  if (state.parent) item.parentId = state.parent.id;

  const pos = intValue(el, 'PositionNumber');
  if (!id.isDevice) {
    if (state.rack !== undefined) item.rack = state.rack;
    // A module inside a module (sub-module) keeps the parent's slot.
    const parentIsModule = state.parent && state.parent.slot !== undefined;
    if (parentIsModule) {
      item.slot = state.parent!.slot;
      if (pos !== undefined) item.subslot = pos;
    } else if (pos !== undefined) item.slot = pos;
  }

  const local = localScope(el);
  const addresses = local.flatMap(readAddresses);
  if (addresses.length > 0) item.addresses = addresses;
  const net = networkAddress(local);
  if (net) item.networkAddress = net;
  const comment = attrValue(el, 'Comment');
  if (comment) item.comment = comment;
  return item;
}

/** The element plus descendants that are not items themselves (interfaces, ports, nodes). */
function localScope(el: XNode, out: XNode[] = []): XNode[] {
  out.push(el);
  for (const c of kids(el, 'InternalElement')) if (!isItem(identify(c))) localScope(c, out);
  return out;
}

/**
 * Address > {any name} > StartAddress, Length, IoType ("Input" | "Output").
 * Length is given in bits; converted to bytes.
 */
function readAddresses(el: XNode): { area: 'I' | 'Q'; start: number; length: number }[] {
  const addr = attr(el, 'Address');
  if (!addr) return [];
  const out: { area: 'I' | 'Q'; start: number; length: number }[] = [];
  for (const range of kids(addr, 'Attribute')) {
    const io = (attrValue(range, 'IoType') ?? '').toLowerCase();
    const start = Number(attrValue(range, 'StartAddress'));
    const bits = Number(attrValue(range, 'Length'));
    if (!Number.isFinite(start) || !Number.isFinite(bits) || (io !== 'input' && io !== 'output')) continue;
    out.push({ area: io === 'input' ? 'I' : 'Q', start, length: Math.ceil(bits / 8) });
  }
  return out;
}

/** PROFINET device name first, else an IP / PROFIBUS address found on a node. */
function networkAddress(local: XNode[]): string | undefined {
  for (const name of ['PnDeviceName', 'ProfinetDeviceName', 'DeviceName']) {
    for (const el of local) {
      const v = attrValue(el, name);
      if (v) return v;
    }
  }
  for (const el of local) {
    const v = attrValue(el, 'NetworkAddress');
    if (v) return v;
  }
  return undefined;
}

// ---------------------------------------------------------------- type heuristics

const TYPE_RULES: [RegExp, HardwareType][] = [
  [/^6ES7(21[0-9]|31[0-9]|41[0-9]|51[0-9])/, 'cpu'], // S7-1200, S7-300, S7-400, S7-1500 (incl. ET 200SP CPU)
  [/^6EP|^6ES7(307|407|505|507)/, 'ps'],
  [/^6ES715[0-9]/, 'im'], // IM 151/153/155
  [/^6ES7(13[1-6]|22[1-4]|23[1-5]|32[1-7]|33[1-8]|42[1-2]|43[1-2]|52[1-3]|53[1-4])/, 'io'],
  [/^6ES7(137|24[01]|34[01]|54[0-5])/, 'cp'], // CM PtP / CP 340/341
  [/^6ES7(138|35[0-5]|45[0-5]|55[0-1])/, 'fm'], // technology / function modules
  [/^6GK/, 'cp'],
  [/^6S[LE]/, 'drive'], // SINAMICS / MICROMASTER
  [/^6AV/, 'hmi'],
];

export function classifyHardware(order: string | undefined, name: string, isDevice = false): HardwareType {
  if (order) {
    for (const [re, type] of TYPE_RULES) if (re.test(order)) return type;
    return 'other';
  }
  if (isDevice) return 'other';
  if (/\bCPU\b/i.test(name)) return 'cpu';
  if (/^IM\b/i.test(name)) return 'im';
  return 'other';
}
