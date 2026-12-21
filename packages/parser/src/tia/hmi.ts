/**
 * WinCC Comfort/Advanced HMI exports (TIA Portal Openness, SimaticML), v0.7.
 *
 * STATUS: written from Siemens' Openness documentation and memory of Comfort exports, NOT yet checked against a
 * real export. The parser is deliberately tolerant: it matches local element names, finds tag and screen links
 * wherever they sit inside a screen item, and reports every element type and attribute it does not know as an
 * info diagnostic (aggregated, with counts), so the first real export shows what to add.
 *
 * Files (as the export helper lays them out; detection also works on the root element alone):
 *   <HMI>/Screens/<folder>/<screen>.xml   Document > Hmi.Screen.Screen
 *   <HMI>/Templates/<name>.xml            Document > Hmi.Screen.ScreenTemplate
 *   <HMI>/HMI tags/<table>.xml            Document > Hmi.Tag.TagTable > ObjectList > Hmi.Tag.Tag
 *   <HMI>/Connections/<name>.xml          Document > Hmi.Connection.Connection (any Hmi.* root under Connections/)
 *   <HMI>/Text lists/                     counted, not used yet
 *   <HMI>/Graphic lists/<name>.xml        Hmi.TextGraphicList.GraphicList {ListRange} > Entries {From, To, DefaultEntry}
 *                                         > LinkList > Picture > Name  (v0.8: graphic I/O fields)
 *   <HMI>/Graphics/<name>.<ext>           pictures of the project graphics collection (v0.8, see hmiGraphics.ts)
 *   <HMI>/device.xml                      TagzonHmiDevice (written by the export helper: type, order number)
 *
 * Assumed screen shape (Comfort):
 *   Hmi.Screen.Screen > AttributeList {Name, Number, Width, Height, BackColor "r, g, b"}
 *                     > LinkList > Template > Name
 *                     > ObjectList > Hmi.Screen.ScreenLayer[Layers] {Index} > ObjectList > Hmi.Screen.<Type>[ScreenItems]
 *   item > AttributeList {ObjectName, Left, Top, Width, Height, ForeColor, BackColor, Font, FormatPattern, Mode}
 *        > ObjectList > MultilingualText[Text|TextOff|Unit]
 *                     > Hmi.Screen.Property {Name=ProcessValue} > Hmi.Dynamic.TagConnectionDynamic > LinkList > Tag > Name
 *                     > Hmi.Dynamic.VisibilityAnimation / AppearanceAnimation > LinkList > Tag > Name
 *                     > Hmi.Event.EventHandler {EventType} > Hmi.Dynamic.FunctionList > Hmi.Dynamic.SystemFunctionCall
 *                         {Name=SetBit} > Hmi.Dynamic.Parameter > LinkList > Tag|Screen > Name  (or {Value})
 */
import {
  normalizeAddress,
  normalizeOrderNumber,
  type HmiConnection,
  type HmiDevice,
  type HmiGraphic,
  type HmiGraphicList,
  type HmiItem,
  type HmiItemKind,
  type HmiItemTagRef,
  type HmiScreen,
  type HmiTag,
  type HmiTagRole,
  type ProgramModel,
} from '@tagzon/program-model';
import type { DecodedFile, ParseContext } from '../types.js';
import { classifyOperand } from '../operand.js';
import { kid, kidText, kids, parseXmlDocument, setToolVersion, type XNode } from './simaticml.js';

export type HmiFileKind = 'screen' | 'template' | 'tag-table' | 'connection' | 'device' | 'text-list' | 'graphic-list' | 'other';

export interface HmiFileInfo {
  kind: HmiFileKind;
  /** HMI device the file belongs to (folder name). */
  device: string;
  /** Screen folder path inside "Screens/" (screens only). */
  folder?: string;
  /** Root element type, e.g. "Hmi.Screen.Screen". */
  rootType?: string;
}

/** Folder names the export helper writes under a device folder. */
const SECTION: Record<string, HmiFileKind> = {
  screens: 'screen',
  templates: 'template',
  'screen templates': 'template',
  'hmi tags': 'tag-table',
  connections: 'connection',
  'text lists': 'text-list',
  'graphic lists': 'graphic-list',
};

/** device.xml written by the export helper: TagzonHmiDevice, or TechnicianHmiDevice from helpers before v0.21. */
const isDeviceRoot = (root: string) => root === 'TagzonHmiDevice' || root === 'TechnicianHmiDevice';

function kindFromRoot(root: string): HmiFileKind | undefined {
  if (isDeviceRoot(root)) return 'device';
  if (/^Hmi\.Screen\.ScreenTemplate$/.test(root)) return 'template';
  if (/^Hmi\.Screen\.(Screen|ScreenPopup|ScreenSlidein)$/.test(root)) return 'screen';
  if (/^Hmi\.Tag\.TagTable$/.test(root)) return 'tag-table';
  if (/^Hmi\.(Connection|Communication)\./.test(root)) return 'connection';
  if (/TextList$/.test(root)) return 'text-list';
  if (/GraphicList$/.test(root)) return 'graphic-list';
  return undefined;
}

/**
 * Is this export file part of an HMI device? By root element (Hmi.* / TagzonHmiDevice) and the path segment
 * (Screens, Templates, HMI tags, Connections, ... under the device folder). Undefined for anything else.
 */
export function detectHmiFile(path: string, text: string): HmiFileInfo | undefined {
  if (!/\.xml$/i.test(path)) return undefined;
  const head = text.slice(0, 6000);
  const rootMatch = /<(Hmi\.[\w.]+|TagzonHmiDevice|TechnicianHmiDevice)\b/.exec(head);
  if (!rootMatch) return undefined;
  if (/<SW\.(Blocks|Types|Tags)\./.test(head)) return undefined;
  const rootType = rootMatch[1]!;
  const segs = path.replace(/\\/g, '/').split('/').filter(Boolean);
  const dirs = segs.slice(0, -1);
  const secIdx = dirs.findIndex((s) => SECTION[s.toLowerCase()] !== undefined);
  const byRoot = kindFromRoot(rootType);
  const bySection = secIdx >= 0 ? SECTION[dirs[secIdx]!.toLowerCase()] : undefined;
  let device: string;
  if (secIdx > 0) device = dirs[secIdx - 1]!;
  else if (byRoot === 'device' && dirs.length) device = dirs[dirs.length - 1]!;
  else device = dirs[0] && secIdx !== 0 ? dirs[0] : 'HMI';
  const info: HmiFileInfo = { kind: byRoot ?? bySection ?? 'other', device, rootType };
  if ((info.kind === 'screen' || info.kind === 'template') && secIdx >= 0) {
    const folder = dirs.slice(secIdx + 1).join('/');
    if (folder) info.folder = folder;
  }
  return info;
}

// ================================================================ per-device state and diagnostics

interface DeviceState {
  device: HmiDevice;
  /** Unknown element types -> count (screen items, elements inside items, file roots). */
  unknownTypes: Map<string, number>;
  /** Element type -> unknown attribute name -> count. */
  unknownAttrs: Map<string, Map<string, number>>;
  lists: { text: number; graphic: number };
  /** Values from device.xml. */
  info: { startScreen?: string; width?: number; height?: number };
  files: Map<HmiFileKind, string[]>;
}

/** Folder used for screen templates inside HmiDevice.screens (the model has no separate template list). */
export const HMI_TEMPLATE_FOLDER = '@Templates';

function count<K>(m: Map<K, number>, k: K, n = 1): void {
  m.set(k, (m.get(k) ?? 0) + n);
}

/** Read an AttributeList; names not in `known` are counted as unknown for `type`. */
function attrs(st: DeviceState, el: XNode, type: string, known: Set<string>): Map<string, XNode> {
  const out = new Map<string, XNode>();
  for (const a of kids(kid(el, 'AttributeList'))) {
    out.set(a.name, a);
    if (!known.has(a.name)) {
      let m = st.unknownAttrs.get(type);
      if (!m) st.unknownAttrs.set(type, (m = new Map()));
      count(m, a.name);
    }
  }
  return out;
}

function attrText(m: Map<string, XNode>, ...names: string[]): string | undefined {
  for (const n of names) {
    const t = m.get(n) ? flatText(m.get(n)!).trim() : '';
    if (t) return t;
  }
  return undefined;
}

function num(s: string | undefined): number | undefined {
  if (s === undefined) return undefined;
  const v = Number(s.replace(',', '.'));
  return Number.isFinite(v) ? v : undefined;
}

/** Name of the first LinkList child with one of the given element names (… > LinkList > Tag > Name). */
function linkName(el: XNode, ...names: string[]): string | undefined {
  for (const l of kids(kid(el, 'LinkList'))) {
    if (names.includes(l.name)) {
      const n = kidText(l, 'Name') ?? l.attrs.Name?.trim();
      if (n) return n;
    }
  }
  return undefined;
}

/** Text content of an element including descendants (rich text <body><p>..</p></body>: paragraphs as lines). */
function flatText(n: XNode): string {
  if (!n.children.length) return n.text;
  const parts: string[] = [];
  if (n.text.trim()) parts.push(n.text);
  for (const c of n.children) {
    const t = flatText(c);
    if (c.name === 'br') parts.push('\n');
    else if (t) parts.push(c.name === 'p' && parts.length ? `\n${t}` : t);
  }
  return parts.join('');
}

/** MultilingualText[CompositionName] in the export's first language (en-US preferred, like the PLC parser). */
function mlText(el: XNode, ...compositions: string[]): string | undefined {
  const list = kid(el, 'ObjectList');
  for (const comp of compositions) {
    const mt = kids(list, 'MultilingualText').find((m) => m.attrs.CompositionName === comp);
    if (!mt) continue;
    const items = kids(kid(mt, 'ObjectList'), 'MultilingualTextItem').map((i) => {
      const a = kid(i, 'AttributeList');
      const t = kid(a, 'Text');
      return { culture: kidText(a, 'Culture'), text: t ? flatText(t).trim() : '' };
    });
    const filled = items.filter((i) => i.text);
    const best = filled.find((i) => i.culture === 'en-US') ?? filled[0];
    if (best) return best.text;
  }
  return undefined;
}

/** "182, 182, 182" | "#B6B6B6" | "0xB6B6B6" | "255, 182, 182, 182" (ARGB) -> "#b6b6b6". */
export function hmiColor(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const s = raw.trim();
  const hex = /^(?:#|0x)([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(s);
  if (hex) return `#${hex[1]!.toLowerCase()}`;
  const parts = s.split(/[,;\s]+/).filter(Boolean).map(Number);
  if ((parts.length === 3 || parts.length === 4) && parts.every((p) => Number.isInteger(p) && p >= 0 && p <= 255)) {
    const rgb = parts.length === 4 ? parts.slice(1) : parts;
    return `#${rgb.map((p) => p.toString(16).padStart(2, '0')).join('')}`;
  }
  return undefined;
}

/** "Tahoma, 13px, style=Bold" | "Arial, 10pt" -> 13 / 10. */
function fontSize(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const m = /(?:^|,)\s*(\d+(?:\.\d+)?)\s*(px|pt)?\b/i.exec(raw);
  return m ? Number(m[1]) : undefined;
}

function ioMode(raw: string | undefined): HmiItem['mode'] {
  if (!raw) return undefined;
  const k = raw.toLowerCase().replace(/[^a-z]/g, '');
  if (k === 'output') return 'output';
  if (k === 'input') return 'input';
  if (k === 'inputoutput') return 'input-output';
  return undefined;
}

// ================================================================ screens

const ITEM_KINDS: Record<string, HmiItemKind> = {
  IOField: 'io-field',
  DateTimeField: 'date-time',
  SymbolicIOField: 'symbolic-io',
  TextField: 'text',
  Button: 'button',
  Switch: 'switch',
  Bar: 'bar',
  Gauge: 'gauge',
  GraphicView: 'graphic-view',
  GraphicIOField: 'graphic-io',
  Rectangle: 'rectangle',
  Circle: 'circle',
  Ellipse: 'ellipse',
  Line: 'line',
  Polyline: 'polyline',
  AlarmView: 'alarm-view',
  TrendView: 'trend-view',
};

function itemKind(type: string): HmiItemKind | undefined {
  const short = type.split('.').pop()!;
  if (ITEM_KINDS[short]) return ITEM_KINDS[short];
  if (/Faceplate/i.test(type)) return 'faceplate';
  return undefined;
}

const SCREEN_ATTRS = new Set(['Name', 'Number', 'Width', 'Height', 'BackColor', 'ActiveLayer', 'Visible']);
const LAYER_ATTRS = new Set(['Index', 'Name', 'Visible']);
const ITEM_ATTRS = new Set([
  'ObjectName', 'Name', 'Left', 'Top', 'Width', 'Height', 'ForeColor', 'BackColor', 'Font', 'FormatPattern', 'Mode',
  'Unit', 'Text', 'Layer', 'AutoSizing',
]);
/** Element types inside screen items that the generic tag/event walk understands. */
const KNOWN_INNER = new Set([
  'Hmi.Screen.Property',
  'Hmi.Dynamic.TagConnectionDynamic',
  'Hmi.Dynamic.VisibilityAnimation',
  'Hmi.Dynamic.AppearanceAnimation',
  'Hmi.Dynamic.AppearanceAnimationRange',
  'Hmi.Event.EventHandler',
  'Hmi.Dynamic.FunctionList',
  'Hmi.Dynamic.SystemFunctionCall',
  'Hmi.Dynamic.ScriptCall',
  'Hmi.Dynamic.Parameter',
]);

const isItem = (n: XNode) => n.attrs.CompositionName === 'ScreenItems';
const isLayer = (n: XNode) => n.attrs.CompositionName === 'Layers' || /ScreenLayer$/.test(n.name);

function readScreen(st: DeviceState, root: XNode, info: HmiFileInfo, file: DecodedFile, template: boolean): HmiScreen {
  const type = root.name;
  const a = attrs(st, root, type, SCREEN_ATTRS);
  const fileName = file.path.split('/').pop()!.replace(/\.xml$/i, '');
  const screen: HmiScreen = {
    name: attrText(a, 'Name') ?? fileName,
    width: num(attrText(a, 'Width')) ?? 0,
    height: num(attrText(a, 'Height')) ?? 0,
    items: [],
  };
  const number = num(attrText(a, 'Number'));
  if (number !== undefined) screen.number = number;
  if (template) screen.folder = HMI_TEMPLATE_FOLDER;
  else if (info.folder) screen.folder = info.folder;
  const back = hmiColor(attrText(a, 'BackColor'));
  if (back) screen.backColor = back;
  const tpl = linkName(root, 'Template', 'ScreenTemplate');
  if (tpl) screen.template = tpl;

  const ids = new Set<string>();
  const addItems = (list: XNode | undefined, layer: number | undefined) => {
    for (const c of kids(list)) {
      if (isLayer(c)) {
        const la = attrs(st, c, c.name, LAYER_ATTRS);
        addItems(kid(c, 'ObjectList'), num(attrText(la, 'Index')) ?? layer);
      } else if (isItem(c)) {
        readItem(st, screen, c, layer, ids);
      } else if (c.name.startsWith('Hmi.') && !KNOWN_INNER.has(c.name)) {
        count(st.unknownTypes, c.name);
      }
    }
  };
  addItems(kid(root, 'ObjectList'), undefined);
  return screen;
}

function readItem(st: DeviceState, screen: HmiScreen, el: XNode, layer: number | undefined, ids: Set<string>): void {
  const type = el.name;
  // Groups: draw their members (Comfort stores member positions in screen coordinates).
  if (/\.Group$/.test(type)) {
    attrs(st, el, type, ITEM_ATTRS);
    for (const c of kids(kid(el, 'ObjectList'))) if (isItem(c)) readItem(st, screen, c, layer, ids);
    return;
  }
  let kind = itemKind(type);
  if (!kind) {
    count(st.unknownTypes, type);
    kind = 'other';
  }
  const a = attrs(st, el, type, ITEM_ATTRS);
  const short = type.split('.').pop()!;
  const name = attrText(a, 'ObjectName', 'Name') ?? `${short}_${screen.items.length + 1}`;
  let id = name;
  for (let n = 2; ids.has(id); n++) id = `${name}~${n}`;
  ids.add(id);

  const item: HmiItem = {
    id,
    kind,
    type,
    name,
    left: num(attrText(a, 'Left')) ?? 0,
    top: num(attrText(a, 'Top')) ?? 0,
    width: num(attrText(a, 'Width')) ?? 0,
    height: num(attrText(a, 'Height')) ?? 0,
    tags: [],
  };
  const text = mlText(el, 'Text', 'TextOff', 'Caption', 'Title') ?? attrText(a, 'Text');
  if (text) item.text = text;
  const format = attrText(a, 'FormatPattern');
  if (format) item.format = format;
  const mode = ioMode(attrText(a, 'Mode'));
  if (mode) item.mode = mode;
  const unit = mlText(el, 'Unit') ?? attrText(a, 'Unit');
  if (unit) item.unit = unit;
  const fore = hmiColor(attrText(a, 'ForeColor'));
  if (fore) item.foreColor = fore;
  const back = hmiColor(attrText(a, 'BackColor'));
  if (back) item.backColor = back;
  const fs = fontSize(attrText(a, 'Font'));
  if (fs !== undefined) item.fontSize = fs;
  const itemLayer = num(attrText(a, 'Layer')) ?? layer;
  if (itemLayer !== undefined) item.layer = itemLayer;
  // Pictures (v0.8): a graphic view links one graphic, a graphic I/O field a graphic list.
  const picture = linkName(el, 'Picture', 'Graphic');
  if (picture) item.picture = picture;
  const pictureList = linkName(el, 'PictureList', 'GraphicList');
  if (pictureList) item.pictureList = pictureList;
  if (picture || pictureList) item.pictureFit = /^Stretch/i.test(attrText(a, 'AutoSizing') ?? '') ? 'stretch' : 'contain';

  walkItem(st, item, el, {});
  screen.items.push(item);
}

interface WalkCtx {
  role?: HmiTagRole;
  event?: string;
  action?: string;
}

/**
 * Find every tag and screen link below a screen item (not inside nested items) and decide its role from the
 * elements around it: event handlers -> 'event' (+ event type and system function), visibility -> 'visibility',
 * other animations -> 'appearance', everything else (process value, faceplate interface) -> 'value'.
 */
function walkItem(st: DeviceState, item: HmiItem, el: XNode, wc: WalkCtx): void {
  for (const c of kids(kid(el, 'ObjectList'))) {
    if (isItem(c)) continue;
    if (c.name.startsWith('Hmi.') && !KNOWN_INNER.has(c.name)) count(st.unknownTypes, c.name);
    if (c.name === 'MultilingualText') continue;
    const ca = kid(c, 'AttributeList');
    const next: WalkCtx = { ...wc };
    const eventType = kidText(ca, 'EventType');
    // TIA V1x Comfort: <Hmi.Event.Event><AttributeList><Name>Click</Name>.. > FunctionListEventHandler > FunctionListEntry
    // (Name = system function) > FunctionListEntryParameter. Older / other exports: EventHandler with <EventType>.
    const isEvent = !!eventType || /^Hmi\.Event\.Event(Handler)?$/.test(c.name) || (!next.role && /Event$/.test(c.name));
    if (isEvent) {
      next.role = 'event';
      next.event = eventType ?? (c.name === 'Hmi.Event.Event' ? kidText(ca, 'Name') : undefined) ?? c.attrs.CompositionName ?? next.event;
      next.action = undefined;
    } else if (next.role === 'event') {
      if (/Function|Script/i.test(c.name) && !/List$|Handler$|Parameter/.test(c.name)) {
        const fn = kidText(ca, 'Name');
        if (fn) next.action = fn;
      }
    } else {
      const prop = c.name === 'Hmi.Screen.Property' ? kidText(ca, 'Name') ?? '' : '';
      const marker = `${c.name} ${c.attrs.CompositionName ?? ''} ${prop}`;
      if (/Visib/i.test(marker)) next.role = 'visibility';
      else if (/Animation|Appearance/i.test(marker)) next.role = next.role ?? 'appearance';
    }

    const isParam = next.role === 'event' && /Parameter/.test(c.name);
    const navigates = next.role === 'event' && /^ActivateScreen$/i.test(next.action ?? '');
    // A function parameter links its argument as <Value>: a screen for ActivateScreen, else (SetBit, ...) an HMI tag.
    const tag = linkName(c, 'Tag', 'HmiTag') ?? (isParam && !navigates ? linkName(c, 'Value') : undefined);
    if (tag) addRef(item, { tag, role: next.role ?? 'value', event: next.event, action: next.action });
    if (navigates) {
      const target = linkName(c, 'Screen', 'ScreenName') ?? (isParam && /screen/i.test(kidText(ca, 'Name') ?? '') ? (linkName(c, 'Value') ?? kidText(ca, 'Value')) : undefined);
      if (target && !item.navigateTo) item.navigateTo = target;
    }
    walkItem(st, item, c, next);
  }
}

function addRef(item: HmiItem, r: HmiItemTagRef): void {
  const ref: HmiItemTagRef = { tag: r.tag, role: r.role };
  if (r.role === 'event') {
    if (r.event) ref.event = r.event;
    if (r.action) ref.action = r.action;
  }
  if (!item.tags.some((t) => t.tag === ref.tag && t.role === ref.role && t.event === ref.event && t.action === ref.action)) item.tags.push(ref);
}

// ================================================================ tags, connections, device info

const TAG_ATTRS = new Set(['Name', 'DataType', 'Connection', 'ControllerTag', 'PlcTag', 'Address', 'LogicalAddress', 'AccessMode', 'Length', 'Coding']);

/** Graphic list (v0.8): value ranges -> picture, for graphic I/O fields. */
function readGraphicList(st: DeviceState, root: XNode, file: DecodedFile): void {
  const la = kid(root, 'AttributeList');
  const name = kidText(la, 'Name') ?? file.path.split('/').pop()!.replace(/\.xml$/i, '');
  const range = (kidText(la, 'ListRange') ?? 'Decimal').toLowerCase();
  const list: HmiGraphicList = { name, listRange: range === 'binary' ? 'binary' : range === 'bit' ? 'bit' : 'decimal', entries: [] };
  for (const el of kids(kid(root, 'ObjectList'))) {
    if (!/ListEntry$/.test(el.name)) continue;
    const ea = kid(el, 'AttributeList');
    const entry: HmiGraphicList['entries'][number] = {};
    const from = num(kidText(ea, 'From'));
    const to = num(kidText(ea, 'To'));
    if (from !== undefined) entry.from = from;
    if (to !== undefined) entry.to = to;
    if (kidText(ea, 'DefaultEntry') === 'true') entry.isDefault = true;
    const picture = linkName(el, 'Picture', 'Graphic');
    if (picture) entry.picture = picture;
    list.entries.push(entry);
  }
  (st.device.graphicLists ??= []).push(list);
}

function readTagTable(st: DeviceState, root: XNode, file: DecodedFile): void {
  const ta = kid(root, 'AttributeList');
  const table = kidText(ta, 'Name') ?? file.path.split('/').pop()!.replace(/\.xml$/i, '');
  for (const el of kids(kid(root, 'ObjectList'))) {
    if (el.name !== 'Hmi.Tag.Tag') {
      if (el.name.startsWith('Hmi.')) count(st.unknownTypes, el.name);
      continue;
    }
    const a = attrs(st, el, el.name, TAG_ATTRS);
    const name = attrText(a, 'Name');
    if (!name) continue;
    const tag: HmiTag = { name, table };
    const dataType = linkName(el, 'DataType') ?? attrText(a, 'DataType');
    if (dataType) tag.dataType = dataType;
    const connection = linkName(el, 'Connection') ?? attrText(a, 'Connection');
    if (connection && !/^<?\s*internal/i.test(connection)) tag.connection = connection;
    const plcTag = linkName(el, 'ControllerTag', 'PlcTag') ?? attrText(a, 'ControllerTag', 'PlcTag');
    if (plcTag) tag.plcTag = plcTag;
    const address = attrText(a, 'Address', 'LogicalAddress');
    if (address) tag.address = normalizeAddress(address) ?? address;
    const comment = mlText(el, 'Comment');
    if (comment) tag.comment = comment;
    st.device.tags.push(tag);
  }
}

const CONNECTION_ATTRS = new Set(['Name', 'Partner', 'PartnerName', 'Station', 'CommunicationDriver', 'Comment', 'Online', 'Interface']);

function readConnections(st: DeviceState, root: XNode): void {
  const list = /Connection$/.test(root.name) ? [root] : kids(kid(root, 'ObjectList')).filter((c) => /Connection$/.test(c.name));
  for (const el of list) {
    const a = attrs(st, el, el.name, CONNECTION_ATTRS);
    const name = attrText(a, 'Name');
    if (!name) continue;
    const c: HmiConnection = { name };
    const plc = linkName(el, 'Partner', 'Station', 'Plc', 'Device') ?? attrText(a, 'Partner', 'PartnerName', 'Station');
    if (plc) c.plcName = plc;
    if (!st.device.connections.some((x) => x.name === name)) st.device.connections.push(c);
  }
}

function readDeviceInfo(st: DeviceState, root: XNode): void {
  const t = (n: string) => kidText(root, n) ?? root.attrs[n]?.trim() ?? undefined;
  const typeName = t('TypeName');
  if (typeName) st.device.deviceType = typeName;
  const order = t('OrderNumber');
  if (order) st.device.orderNumber = normalizeOrderNumber(order);
  st.info.width = num(t('Width'));
  st.info.height = num(t('Height'));
  st.info.startScreen = t('StartScreen');
}

// ================================================================ PLC operand resolution

/**
 * Xref/live key of the PLC operand behind an HMI tag, in the format of packages/xref (tag:<Name>,
 * db:<DB>.<member.path> without array indices). Undefined when the PLC side does not know it.
 */
export function resolvePlcKey(model: ProgramModel, tag: Pick<HmiTag, 'connection' | 'plcTag' | 'address'>): string | undefined {
  if (!tag.connection) return undefined;
  const tagsByName = new Map(model.tags.map((t) => [t.name.toLowerCase(), t]));
  const dbs = model.blocks.filter((b) => b.kind === 'DB');
  const findDb = (ref: string) => {
    const clean = ref.replace(/^"(.*)"$/, '$1');
    const m = /^DB\s*(\d+)$/i.exec(clean);
    return m ? dbs.find((b) => b.number === Number(m[1])) : dbs.find((b) => b.name.toLowerCase() === clean.toLowerCase());
  };
  const byAddress = (address: string) => {
    const norm = normalizeAddress(address);
    const t = norm ? model.tags.find((x) => x.address === norm) : undefined;
    return t ? `tag:${t.name}` : undefined;
  };

  if (tag.plcTag) {
    const raw = tag.plcTag.trim().replace(/\[[^\]]*\]/g, '');
    const op = classifyOperand(raw);
    if (op.kind === 'address' && op.address) return byAddress(op.address);
    if (op.kind === 'db-member' && op.db && op.name) {
      const db = findDb(op.db);
      return db ? `db:${db.name}.${op.name}` : undefined;
    }
    if (op.kind === 'symbol' && op.name) {
      const exact = tagsByName.get(op.name.toLowerCase());
      if (exact) return `tag:${exact.name}`;
      const dot = op.name.indexOf('.');
      if (dot > 0) {
        const head = op.name.slice(0, dot);
        const rest = op.name.slice(dot + 1);
        const db = findDb(head);
        if (db) return `db:${db.name}.${rest}`;
        const t = tagsByName.get(head.toLowerCase());
        if (t) return `tag:${t.name}.${rest}`;
      }
      return undefined;
    }
    return undefined;
  }
  if (tag.address) return byAddress(tag.address);
  return undefined;
}

// ================================================================ entry

export interface HmiInputFile extends DecodedFile {
  hmi: HmiFileInfo;
}

const FILE_ORDER: HmiFileKind[] = ['device', 'connection', 'tag-table', 'template', 'screen', 'text-list', 'graphic-list', 'other'];

/** Parse all HMI files of one export into ctx.model.hmi (after the PLC part, so PLC operands can be resolved). */
export function parseHmiFiles(ctx: ParseContext, files: HmiInputFile[], graphics: Map<string, HmiGraphic[]> = new Map()): void {
  if (!files.length) return;
  const states = new Map<string, DeviceState>();
  const state = (name: string) => {
    let st = states.get(name);
    if (!st) {
      st = {
        device: { name, connections: [], tags: [], screens: [] },
        unknownTypes: new Map(),
        unknownAttrs: new Map(),
        lists: { text: 0, graphic: 0 },
        info: {},
        files: new Map(),
      };
      states.set(name, st);
    }
    return st;
  };

  const sorted = [...files].sort((x, y) => FILE_ORDER.indexOf(x.hmi.kind) - FILE_ORDER.indexOf(y.hmi.kind) || x.path.localeCompare(y.path));
  for (const f of sorted) {
    const st = state(f.hmi.device);
    try {
      const root = parseXmlDocument(ctx, f);
      if (!root) continue;
      const doc = kid(root, 'Document') ?? root;
      setToolVersion(ctx, doc);
      const el = kids(doc).find((c) => c.name.startsWith('Hmi.') || isDeviceRoot(c.name));
      if (!el) {
        ctx.diag({ severity: 'info', code: 'hmi-unknown-file', message: 'HMI file without a known root element; skipped', file: f.path });
        continue;
      }
      switch (f.hmi.kind) {
        case 'device': readDeviceInfo(st, el); break;
        case 'connection': readConnections(st, el); break;
        case 'tag-table': readTagTable(st, el, f); break;
        case 'template':
        case 'screen': {
          const screen = readScreen(st, el, f.hmi, f, f.hmi.kind === 'template');
          const dup = st.device.screens.findIndex((s) => s.name === screen.name && (s.folder === HMI_TEMPLATE_FOLDER) === (screen.folder === HMI_TEMPLATE_FOLDER));
          if (dup >= 0) ctx.diag({ severity: 'warning', code: 'hmi-duplicate-screen', message: `${st.device.name}: screen ${screen.name} appears twice; first kept`, file: f.path });
          else st.device.screens.push(screen);
          break;
        }
        case 'text-list': st.lists.text++; break;
        case 'graphic-list': readGraphicList(st, el, f); break;
        case 'other': count(st.unknownTypes, el.name); break;
      }
    } catch (err) {
      ctx.diag({ severity: 'error', code: 'parser-crash', message: `HMI parser failed: ${(err as Error).message}`, file: f.path });
    }
  }

  const model = ctx.model;
  const devices: HmiDevice[] = [];
  for (const st of [...states.values()].sort((x, y) => x.device.name.localeCompare(y.device.name))) {
    const d = st.device;
    if (!d.screens.length && !d.tags.length && !d.connections.length && !d.deviceType) continue;

    // Screens by number (then name), templates last.
    const isTpl = (s: HmiScreen) => (s.folder === HMI_TEMPLATE_FOLDER ? 1 : 0);
    d.screens.sort((x, y) => isTpl(x) - isTpl(y) || (x.number ?? Infinity) - (y.number ?? Infinity) || x.name.localeCompare(y.name));

    // Device type from the hardware export when the helper's device.xml is missing.
    if (!d.deviceType || !d.orderNumber) {
      const hw = model.hardware.find((h) => h.type === 'hmi' && (h.station === d.name || h.name === d.name));
      if (hw) {
        d.orderNumber ??= hw.orderNumber;
        if (!d.deviceType && hw.name !== d.name) d.deviceType = hw.name;
      }
    }
    // Resolution: device.xml, else the most common screen size.
    const screensOnly = d.screens.filter((s) => s.folder !== HMI_TEMPLATE_FOLDER);
    if (st.info.width && st.info.height) {
      d.width = st.info.width;
      d.height = st.info.height;
    } else {
      const sizes = new Map<string, number>();
      for (const s of d.screens) if (s.width > 0 && s.height > 0) count(sizes, `${s.width}x${s.height}`);
      const best = [...sizes.entries()].sort((x, y) => y[1] - x[1])[0];
      if (best) [d.width, d.height] = best[0].split('x').map(Number) as [number, number];
    }
    // Screens without their own size take the device size.
    for (const s of d.screens) {
      if (!s.width && d.width) s.width = d.width;
      if (!s.height && d.height) s.height = d.height;
    }
    // Start screen: device.xml, else the screen with the lowest number (Openness does not expose the runtime
    // settings' start screen for Comfort panels).
    if (st.info.startScreen) d.startScreen = st.info.startScreen;
    else {
      const first = [...screensOnly].sort((x, y) => (x.number ?? Infinity) - (y.number ?? Infinity) || x.name.localeCompare(y.name))[0];
      if (first) d.startScreen = first.name;
    }

    // PLC operands.
    const unresolved: HmiTag[] = [];
    for (const t of d.tags) {
      if (!t.connection) continue;
      const conn = d.connections.find((c) => c.name === t.connection);
      const otherPlc = conn?.plcName && model.plc.name && conn.plcName !== model.plc.name;
      const key = otherPlc ? undefined : resolvePlcKey(model, t);
      if (key) t.plcKey = key;
      else unresolved.push(t);
    }
    if (unresolved.length) {
      const shown = unresolved.slice(0, 10).map((t) => `${t.name} (${t.plcTag ?? t.address ?? 'no PLC tag'})`).join(', ');
      ctx.diag({
        severity: 'warning',
        code: 'hmi-unresolved-tag',
        message: `${d.name}: ${unresolved.length} HMI tag(s) with a PLC connection could not be matched to the PLC program: ${shown}${unresolved.length > 10 ? ', ...' : ''}`,
      });
    }
    // Tags used on screens but missing in the tag tables.
    const known = new Set(d.tags.map((t) => t.name));
    const missing = new Set(d.screens.flatMap((s) => s.items.flatMap((i) => i.tags.map((r) => r.tag))).filter((n) => !known.has(n)));
    if (missing.size) {
      ctx.diag({ severity: 'info', code: 'hmi-tag-missing', message: `${d.name}: ${missing.size} tag(s) used on screens are not in the exported HMI tag tables: ${[...missing].slice(0, 10).join(', ')}` });
    }

    for (const [type, n] of [...st.unknownTypes.entries()].sort()) {
      ctx.diag({ severity: 'info', code: 'hmi-unknown-type', message: `${d.name}: element type ${type} not understood (${n}x); shown as "other" or ignored` });
    }
    for (const [type, m] of [...st.unknownAttrs.entries()].sort()) {
      const list = [...m.entries()].sort().map(([k, n]) => `${k} (${n})`).join(', ');
      ctx.diag({ severity: 'info', code: 'hmi-unknown-attribute', message: `${d.name}: ${type} attributes not read: ${list}` });
    }
    if (st.lists.text) {
      ctx.diag({ severity: 'info', code: 'hmi-lists-skipped', message: `${d.name}: ${st.lists.text} text list(s) exported but not shown yet` });
    }
    d.graphicLists?.sort((x, y) => x.name.localeCompare(y.name));

    // Pictures (v0.8): the device's Graphics folder; report pictures used on screens or in lists that are not there.
    const pics = graphics.get(d.name);
    if (pics?.length) d.graphics = pics;
    const have = new Set(pics?.map((g) => g.name));
    const used = new Set([
      ...d.screens.flatMap((s) => s.items.map((i) => i.picture)),
      ...(d.graphicLists ?? []).flatMap((l) => l.entries.map((e) => e.picture)),
    ].filter((n): n is string => !!n));
    const lists = new Set(d.graphicLists?.map((l) => l.name));
    const noList = new Set(d.screens.flatMap((s) => s.items.map((i) => i.pictureList)).filter((n): n is string => !!n && !lists.has(n)));
    const noPicture = [...used].filter((n) => !have.has(n)).sort();
    if (noPicture.length) {
      ctx.diag({
        severity: 'info',
        code: 'hmi-graphic-missing',
        message: `${d.name}: ${noPicture.length} picture(s) used on screens are not in the export (Graphics folder; export helper 0.8 or later): ${noPicture.slice(0, 10).join(', ')}${noPicture.length > 10 ? ', ...' : ''}`,
      });
    }
    if (noList.size) {
      ctx.diag({ severity: 'info', code: 'hmi-graphic-list-missing', message: `${d.name}: graphic list(s) used on screens but not exported: ${[...noList].sort().join(', ')}` });
    }
    devices.push(d);
  }
  if (devices.length) model.hmi = devices;
}
