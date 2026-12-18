/**
 * Pure helpers of the HMI screen viewer (v0.7): output formats, kind -> renderer, visibility, layer order,
 * scaling and links. Display only: nothing here (or in the viewer) can send a value to a panel or a PLC.
 */
import type {
  HmiDeviceSummary,
  HmiGraphicList,
  HmiGraphicListEntry,
  HmiItem,
  HmiItemKind,
  HmiItemTagRef,
  HmiPicture,
  HmiScreenView,
  HmiUsage,
  LiveValue,
} from '@technician/api-contract';
import type { MessageKey, TFunction } from '../i18n';
import { formatLive, isGood, isWaiting, type LiveCell } from '../online/liveValues';

// ---------------------------------------------------------------- formats

/**
 * Text of a value in a WinCC IO-field output format:
 * - decimal: optional "s" (signed), optional leading "0" (pad with zeros), 9s for integer digits, ".9.." decimals:
 *   "s999.9" -> one decimal, "s99" / "999" -> integer, "0999" -> 4 digits with leading zeros;
 * - hexadecimal: "FFFF" -> upper-case hex padded to the pattern length;
 * - binary: "1111 1111" / "11111111" -> binary padded to the number of 1s.
 * Booleans are 1/0, strings as they are. Unknown or absent formats show the raw value.
 * Values wider than the pattern are shown in full (the panel would show ###; here the value matters more).
 */
export function applyHmiFormat(value: LiveValue['value'] | undefined, format?: string): string {
  if (value === null || value === undefined) return '–';
  if (typeof value === 'boolean') return value ? '1' : '0';
  if (typeof value === 'string') return value;
  if (!Number.isFinite(value)) return String(value);
  const f = format?.trim() ?? '';
  const dec = /^([sS])?(0)?(9+)(?:[.,](9+))?$/.exec(f);
  if (dec) {
    const decimals = dec[4]?.length ?? 0;
    const width = (dec[2] ? 1 : 0) + dec[3]!.length;
    let text = Math.abs(value).toFixed(decimals);
    if (dec[2]) {
      const [int, frac] = text.split('.');
      text = int!.padStart(width, '0') + (frac !== undefined ? `.${frac}` : '');
    }
    const zero = Number(text) === 0;
    return value < 0 && !zero ? `-${text}` : text;
  }
  if (/^[Ff]+$/.test(f)) return (Math.trunc(value) >>> 0).toString(16).toUpperCase().padStart(f.length, '0');
  const bin = f.replace(/\s+/g, '');
  if (bin.length > 1 && /^1+$/.test(bin)) return (Math.trunc(value) >>> 0).toString(2).padStart(bin.length, '0');
  return formatLive(value);
}

// ---------------------------------------------------------------- kinds

export type HmiRenderer = 'text' | 'value' | 'clock' | 'button' | 'bar' | 'shape' | 'line' | 'placeholder';

/**
 * The item's kind, corrected for versions parsed before date/time fields had their own kind (they were stored as
 * IO fields; the original export type still says DateTimeField).
 */
export function kindOf(item: Pick<HmiItem, 'kind' | 'type'>): HmiItemKind {
  if (item.kind === 'io-field' && /(^|\.)DateTimeField$/.test(item.type)) return 'date-time';
  return item.kind;
}

/**
 * A date/time field draws the panel's clock: the local date and time, ticking, like the panel shows its own system
 * time. One with a process tag shows that tag's value instead (a date/time from the PLC).
 */
export function isClock(item: Pick<HmiItem, 'kind' | 'type' | 'tags'>): boolean {
  return kindOf(item) === 'date-time' && refsOf(item, 'value').length === 0;
}

/** Local date and time as the panel shows it: date, then time with seconds, in the browser's locale. */
export function formatPanelClock(d: Date, locale?: string): string {
  return d.toLocaleString(locale, { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' });
}

/** How the viewer draws an item: a date/time field with a process tag is drawn like an IO field. */
export function rendererOfItem(item: Pick<HmiItem, 'kind' | 'type' | 'tags'>): HmiRenderer {
  const kind = kindOf(item);
  if (kind === 'date-time' && !isClock(item)) return 'value';
  return rendererOf(kind);
}

/** How the viewer draws an item kind. Pictures, views and faceplates become labelled placeholder boxes. */
export function rendererOf(kind: HmiItemKind): HmiRenderer {
  switch (kind) {
    case 'date-time':
      return 'clock';
    case 'text':
      return 'text';
    case 'io-field':
    case 'symbolic-io':
      return 'value';
    case 'button':
    case 'switch':
      return 'button';
    case 'bar':
    case 'gauge':
      return 'bar';
    case 'rectangle':
    case 'circle':
    case 'ellipse':
      return 'shape';
    case 'line':
      return 'line';
    default:
      return 'placeholder';
  }
}

/** Items a panel user could operate (drawn inert here, with a lock on hover/focus). */
export function isOperable(item: Pick<HmiItem, 'kind' | 'mode' | 'tags'>): boolean {
  if (item.kind === 'button' || item.kind === 'switch') return true;
  if ((item.kind === 'io-field' || item.kind === 'symbolic-io' || item.kind === 'date-time') && (item.mode === 'input' || item.mode === 'input-output')) return true;
  return item.tags.some((r) => r.role === 'event');
}

// ---------------------------------------------------------------- tags and values

export type HmiTagInfo = HmiScreenView['tags'][string];

export function refsOf(item: Pick<HmiItem, 'tags'>, role: HmiItemTagRef['role']): HmiItemTagRef[] {
  return item.tags.filter((r) => r.role === role);
}

/** The PLC key behind an HMI tag reference (undefined: internal tag or not resolvable). */
export function plcKeyOf(ref: Pick<HmiItemTagRef, 'tag'> | undefined, tags: HmiScreenView['tags']): string | undefined {
  return ref ? tags[ref.tag]?.plcKey : undefined;
}

export type ValueState = 'offline' | 'ok' | 'stale' | 'wait' | 'bad' | 'unmapped';

export interface ShownValue {
  state: ValueState;
  /** Text shown in the item ("–" for bad / unmapped; the HMI tag name when offline). */
  text: string;
  /** Formatted value incl. unit, for aria labels (undefined when there is no value). */
  value?: string;
  quality?: string;
}

/**
 * What a value item shows.
 * Offline: the HMI tag name (muted). Online: the formatted live value; "–" when the tag has no PLC key
 * (internal / unresolved) or the quality is not Good; "…" while waiting for the first value.
 */
export function shownValue(
  item: Pick<HmiItem, 'format' | 'unit' | 'tags'>,
  tags: HmiScreenView['tags'],
  online: boolean,
  cellOf: (key: string) => LiveCell | undefined,
  staleOf: (cell: LiveCell) => boolean = () => false,
): ShownValue {
  const ref = refsOf(item, 'value')[0];
  if (!online) return { state: 'offline', text: ref?.tag ?? '' };
  const key = plcKeyOf(ref, tags);
  if (!key) return { state: 'unmapped', text: '–' };
  const cell = cellOf(key);
  if (!cell || isWaiting(cell.quality)) return { state: 'wait', text: '…' };
  if (!isGood(cell.quality)) return { state: 'bad', text: '–', quality: cell.quality };
  const text = applyHmiFormat(cell.value, item.format);
  const value = item.unit ? `${text} ${item.unit}` : text;
  return { state: staleOf(cell) ? 'stale' : 'ok', text, value, quality: cell.quality };
}

export type Visibility = 'visible' | 'hidden' | 'unknown';

/**
 * Visibility animation. The export does not carry the configured range, so the usual Comfort setup is assumed:
 * the item is shown while its tag is TRUE / non-zero and hidden at FALSE / 0. Items without a visibility tag are
 * visible; offline, missing or bad values are "unknown" (drawn normally).
 */
export function visibilityOf(item: Pick<HmiItem, 'tags'>, tags: HmiScreenView['tags'], online: boolean, cellOf: (key: string) => LiveCell | undefined): Visibility {
  const refs = refsOf(item, 'visibility');
  if (refs.length === 0) return 'visible';
  if (!online) return 'unknown';
  let unknown = false;
  for (const ref of refs) {
    const key = plcKeyOf(ref, tags);
    const cell = key ? cellOf(key) : undefined;
    if (!cell || !isGood(cell.quality) || cell.value === null || typeof cell.value === 'string') {
      unknown = true;
      continue;
    }
    if (cell.value === false || cell.value === 0) return 'hidden';
  }
  return unknown ? 'unknown' : 'visible';
}

/**
 * How an item with its visibility is drawn (v0.17).
 *  - 'normal': as configured.
 *  - 'skip': not drawn, like on the panel: hidden by its condition, or (offline) an item that only appears under a
 *    condition (fault texts, trip banners). A panel without PLC values starts with those tags at 0, so they are hidden.
 *  - 'conditional': drawn with a dashed outline and the "hidden" label (showConditional on: to see and inspect them).
 * Online, an item whose condition cannot be read (no PLC key, bad quality) is drawn normally.
 */
export type DrawMode = 'normal' | 'skip' | 'conditional';
export function drawModeOf(vis: Visibility, online: boolean, showConditional: boolean): DrawMode {
  if (vis === 'visible') return 'normal';
  if (vis === 'unknown' && online) return 'normal';
  return showConditional ? 'conditional' : 'skip';
}

/** Fill fraction of a bar / gauge, only when limits are known (the export carries none today). */
export function barFill(value: LiveValue['value'] | undefined, min?: number, max?: number): number | undefined {
  if (typeof value !== 'number' || min === undefined || max === undefined || !(max > min)) return undefined;
  return Math.min(1, Math.max(0, (value - min) / (max - min)));
}

// ---------------------------------------------------------------- order and layout

export interface PlacedItem {
  item: HmiItem;
  /** 'template' items come from the template screen and are drawn underneath. */
  source: 'template' | 'screen';
  /** Drawing order (CSS z-index). */
  z: number;
}

/**
 * Template items first, then screen items; inside each by layer (ascending, stable).
 * Returned in reading order (top, then left) for keyboard navigation; `z` keeps the drawing order.
 */
export function placeItems(view: Pick<HmiScreenView, 'screen' | 'template'>): PlacedItem[] {
  const byLayer = (items: HmiItem[]) => items.map((item, i) => ({ item, i })).sort((a, b) => (a.item.layer ?? 0) - (b.item.layer ?? 0) || a.i - b.i);
  const drawn = [
    ...byLayer(view.template?.items ?? []).map(({ item }) => ({ item, source: 'template' as const })),
    ...byLayer(view.screen.items).map(({ item }) => ({ item, source: 'screen' as const })),
  ].map((p, z) => ({ ...p, z: z + 1 }));
  return drawn.sort((a, b) => a.item.top - b.item.top || a.item.left - b.item.left || a.z - b.z);
}

/** Native size of the drawing: the screen's, else the device's, else the bounding box of the items. */
export function nativeSize(view: Pick<HmiScreenView, 'screen' | 'template' | 'device'>): { width: number; height: number } {
  const items = [...(view.template?.items ?? []), ...view.screen.items];
  const w = view.screen.width || view.device.width || Math.max(1, ...items.map((i) => i.left + i.width));
  const h = view.screen.height || view.device.height || Math.max(1, ...items.map((i) => i.top + i.height));
  return { width: w, height: h };
}

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 3;

/** Scale that fits the native width into the available width (never above 2x, never below MIN_ZOOM). */
export function fitScale(available: number, native: number): number {
  if (!(available > 0) || !(native > 0)) return 1;
  return clampZoom(Math.min(2, available / native));
}

export function clampZoom(z: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(z * 1000) / 1000));
}

/** Next zoom step (x1.25 in / out). */
export function zoomStep(z: number, dir: 1 | -1): number {
  return clampZoom(dir > 0 ? z * 1.25 : z / 1.25);
}

/** Folder the parser stores template screens in (they are drawn under screens, not listed). */
export const TEMPLATE_FOLDER = '@Templates';

export function isTemplateScreen(s: { folder?: string }): boolean {
  return s.folder === TEMPLATE_FOLDER;
}

/** Screens (templates left out) grouped by folder ('' = device root first), each sorted by number, then name. */
export function groupScreens(screens: HmiDeviceSummary['screens']): { folder: string; screens: HmiDeviceSummary['screens'] }[] {
  const map = new Map<string, HmiDeviceSummary['screens']>();
  for (const s of screens) {
    if (isTemplateScreen(s)) continue;
    const f = s.folder ?? '';
    map.set(f, [...(map.get(f) ?? []), s]);
  }
  const cmp = (a: HmiDeviceSummary['screens'][number], b: HmiDeviceSummary['screens'][number]) =>
    (a.number ?? Number.MAX_SAFE_INTEGER) - (b.number ?? Number.MAX_SAFE_INTEGER) || a.name.localeCompare(b.name);
  return [...map.entries()]
    .sort(([a], [b]) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)))
    .map(([folder, list]) => ({ folder, screens: [...list].sort(cmp) }));
}

// ---------------------------------------------------------------- links

export interface HmiTarget {
  device?: string;
  screen?: string;
  item?: string;
}

/** Link to the HMI viewer: /machines/m/versions/v/hmi?device=..&screen=..&item=.. */
export function hmiHref(machineId: string, versionId: string, target: HmiTarget = {}): string {
  const q = new URLSearchParams();
  if (target.device) q.set('device', target.device);
  if (target.screen) q.set('screen', target.screen);
  if (target.item) q.set('item', target.item);
  const s = q.toString();
  return `/machines/${encodeURIComponent(machineId)}/versions/${encodeURIComponent(versionId)}/hmi${s ? `?${s}` : ''}`;
}

/** Link to the tag card / cross-reference of a PLC key in the code tab. */
export function xrefHref(machineId: string, versionId: string, key: string): string {
  return `/machines/${encodeURIComponent(machineId)}/versions/${encodeURIComponent(versionId)}/blocks?xref=${encodeURIComponent(key)}`;
}

/** The PLC side of an HMI tag as text: plcTag, else address, else ''. */
export function plcText(tag: Pick<HmiTagInfo, 'plcTag' | 'address'> | undefined): string {
  if (!tag) return '';
  if (tag.plcTag && tag.address && tag.plcTag !== tag.address) return `${tag.plcTag} (${tag.address})`;
  return tag.plcTag ?? tag.address ?? '';
}

/** URL value of a selected item: the plain id for screen items, "template:<id>" for template items. */
export function itemParam(p: Pick<PlacedItem, 'source' | 'item'>): string {
  return p.source === 'template' ? `template:${p.item.id}` : p.item.id;
}

/** The item an `item` URL value names: "template:<id>" in the template, a plain id on the screen, then the template. */
export function findPlaced(placed: readonly PlacedItem[], param: string | null | undefined): PlacedItem | undefined {
  if (!param) return undefined;
  if (param.startsWith('template:')) {
    const id = param.slice('template:'.length);
    return placed.find((p) => p.source === 'template' && p.item.id === id);
  }
  return placed.find((p) => p.source === 'screen' && p.item.id === param) ?? placed.find((p) => p.source === 'template' && p.item.id === param);
}

/** "Klick: SetBit Start_PB" (unknown events and functions as exported). */
export function eventText(t: TFunction, ref: Pick<HmiItemTagRef, 'event' | 'action' | 'tag'>): string {
  const key = `hmi.event.${ref.event ?? ''}` as MessageKey;
  const ev = ref.event ? (t(key) === key ? ref.event : t(key)) : '';
  if (!ev && !ref.action) return ref.tag;
  return t('hmi.eventText', { event: ev || '?', action: ref.action ?? '', tag: ref.tag }).replace(/\s+/g, ' ').trim();
}


/**
 * Viewer target of an HMI usage. A usage on a template screen (folder @Templates) opens the device's start screen
 * (else its first screen) with the template item selected, since templates are only drawn under screens.
 */
export function usageTarget(u: Pick<HmiUsage, 'device' | 'screen' | 'itemId'>, devices: readonly Pick<HmiDeviceSummary, 'name' | 'startScreen' | 'screens'>[] | undefined): HmiTarget {
  const dev = devices?.find((d) => d.name === u.device);
  const scr = dev?.screens.find((s) => s.name === u.screen);
  if (!dev || !scr || !isTemplateScreen(scr)) return { device: u.device, screen: u.screen, item: u.itemId };
  const shown = dev.screens.filter((s) => !isTemplateScreen(s));
  const start = shown.find((s) => s.name === dev.startScreen) ?? groupScreens(shown)[0]?.screens[0];
  return { device: u.device, screen: start?.name ?? u.screen, item: `template:${u.itemId}` };
}

/**
 * WinCC system functions that change a tag's value. An HMI event calling one of them on a tag writes that PLC
 * operand from the panel: "Not written in the program" alone would send a technician looking in the wrong place.
 */
const HMI_WRITE_FUNCTIONS = new Set(
  ['SetBit', 'ResetBit', 'InvertBit', 'SetBitWhileKeyPressed', 'SetValue', 'IncreaseValue', 'DecreaseValue', 'IncreaseTag', 'DecreaseTag', 'ShiftAndMask', 'SetBitInTag', 'ResetBitInTag', 'InvertBitInTag', 'LinearScaling', 'InverseLinearScaling'].map((f) => f.toLowerCase()),
);

/** The HMI usages that write the operand (button/key events calling a value-changing system function). */
export function hmiWrites<T extends { role: string; action?: string }>(usage: readonly T[] | undefined): T[] {
  return (usage ?? []).filter((u) => u.role === 'event' && !!u.action && HMI_WRITE_FUNCTIONS.has(u.action.toLowerCase()));
}

// ---------------------------------------------------------------- pictures (v0.8)

/** Entry of a graphic list for a value: Decimal ranges, Binary 0/1, Bit = lowest set bit; else the default entry. */
export function graphicListEntry(list: HmiGraphicList, value: LiveValue['value'] | undefined): HmiGraphicListEntry | undefined {
  const fallback = list.entries.find((e) => e.isDefault);
  const n = typeof value === 'boolean' ? (value ? 1 : 0) : typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  if (!Number.isFinite(n)) return fallback;
  const plain = list.entries.filter((e) => !e.isDefault);
  let hit: HmiGraphicListEntry | undefined;
  if (list.listRange === 'binary') hit = plain.find((e) => e.from === (n ? 1 : 0));
  else if (list.listRange === 'bit') {
    const v = Math.trunc(n) >>> 0;
    const bit = v === 0 ? -1 : Math.log2(v & -v);
    hit = plain.find((e) => e.from === bit);
  } else hit = plain.find((e) => e.from !== undefined && n >= e.from && n <= (e.to ?? e.from));
  return hit ?? fallback;
}

export interface ShownPicture {
  /** Graphic name (undefined: a graphic list with no entry for the value). */
  name?: string;
  picture?: HmiPicture;
}

/**
 * Picture an item shows: its own (graphic view), or the graphic list entry for its process value (graphic I/O
 * field). Offline, or without a usable value, a list shows its default entry, else its first picture.
 */
export function shownPicture(
  item: Pick<HmiItem, 'picture' | 'pictureList' | 'tags'>,
  view: Pick<HmiScreenView, 'tags' | 'pictures' | 'graphicLists'>,
  online: boolean,
  cellOf: (key: string) => LiveCell | undefined,
): ShownPicture | undefined {
  const pic = (name: string | undefined): ShownPicture => ({ name, picture: name ? (view.pictures?.[name] ?? { missing: true }) : undefined });
  if (item.picture) return pic(item.picture);
  if (!item.pictureList) return undefined;
  const list = view.graphicLists?.[item.pictureList];
  if (!list) return { name: undefined };
  const resting = list.entries.find((e) => e.isDefault && e.picture) ?? list.entries.find((e) => e.picture);
  if (!online) return pic(resting?.picture);
  const key = plcKeyOf(refsOf(item, 'value')[0], view.tags);
  const cell = key ? cellOf(key) : undefined;
  if (!cell || !isGood(cell.quality)) return pic(resting?.picture);
  return pic(graphicListEntry(list, cell.value)?.picture);
}
