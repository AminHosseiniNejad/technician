/**
 * Draws an HMI screen (template underneath) at native pixel size, scaled with a CSS transform.
 * Every item is a plain button that opens its details: nothing here can operate the panel or write to the PLC.
 */
import { useEffect, useState, type CSSProperties } from 'react';
import type { HmiItem, HmiScreenView } from '@technician/api-contract';
import { useI18n, useT, type MessageKey, type TFunction } from '../i18n';
import { useLive } from '../online/LiveContext';
import type { LiveCell } from '../online/liveValues';
import { staleIn } from '../online/useLive';
import { Icon } from '../util/Status';
import {
  applyHmiFormat,
  drawModeOf,
  formatPanelClock,
  isOperable,
  kindOf,
  nativeSize,
  placeItems,
  plcKeyOf,
  refsOf,
  rendererOf,
  rendererOfItem,
  shownPicture,
  shownValue,
  visibilityOf,
  type PlacedItem,
  type ShownPicture,
  type ShownValue,
} from './hmiUtil';

export interface LiveAccess {
  online: boolean;
  cellOf: (key: string) => LiveCell | undefined;
  staleOf: (cell: LiveCell) => boolean;
}

/** Live access from the surrounding LiveContext (offline: nothing). */
export function useLiveAccess(): LiveAccess {
  const live = useLive();
  if (!live) return { online: false, cellOf: () => undefined, staleOf: () => false };
  return { online: true, cellOf: (k) => live.state.values.get(k), staleOf: (c) => staleIn(live.state, c, live.samplingMs) };
}

export const kindLabel = (t: TFunction, kind: HmiItem['kind']) => t(`hmi.kind.${kind}` as MessageKey);
/** Kind label of an item (date/time fields of older versions included). */
export const itemKindLabel = (t: TFunction, item: Pick<HmiItem, 'kind' | 'type'>) => kindLabel(t, kindOf(item));

/** Accessible name of an item: "IO-fält Motorvarvtal, värde 45.1 %". */
export function itemAriaLabel(t: TFunction, item: HmiItem, shown: ShownValue | undefined, hidden: boolean): string {
  const kind = itemKindLabel(t, item);
  let s =
    shown?.value !== undefined
      ? t('hmi.aria.value', { kind, name: item.name, value: shown.value })
      : shown && (shown.state === 'bad' || shown.state === 'unmapped')
        ? t('hmi.aria.value', { kind, name: item.name, value: '–' })
        : item.text
          ? t('hmi.aria.text', { kind, name: item.name, text: item.text })
          : t('hmi.aria.plain', { kind, name: item.name });
  if (shown?.state === 'stale') s += t('hmi.aria.staleSuffix');
  if (hidden) s += t('hmi.aria.hiddenSuffix');
  return s;
}

export function HmiCanvas({
  view,
  scale,
  selected,
  onSelect,
  navigate,
  showConditional = false,
}: {
  view: HmiScreenView;
  scale: number;
  selected?: PlacedItem;
  onSelect: (p: PlacedItem) => void;
  /** Draw items that are hidden by their condition (or, offline, appear only under one) with a dashed outline. */
  showConditional?: boolean;
  /** Screen-change buttons switch the view (like ActivateScreen on the panel); undefined: every click selects. */
  navigate?: { exists: (screen: string) => boolean; open: (screen: string) => void };
}) {
  const t = useT();
  const live = useLiveAccess();
  const { width, height } = nativeSize(view);
  const placed = placeItems(view);
  return (
    <div className="hmi-stage" style={{ width: width * scale, height: height * scale }}>
      <div
        className="hmi-screen"
        role="group"
        aria-label={t('hmi.viewer', { name: view.screen.name })}
        style={{ width, height, transform: `scale(${scale})`, background: view.screen.backColor ?? view.template?.backColor ?? '#ffffff' }}
      >
        {placed.map((p) => (
          <HmiItemView
            key={`${p.source}:${p.item.id}`}
            p={p}
            view={view}
            live={live}
            selected={!!selected && selected.source === p.source && selected.item.id === p.item.id}
            onSelect={onSelect}
            navigate={navigate}
            showConditional={showConditional}
          />
        ))}
      </div>
    </div>
  );
}

function HmiItemView({
  p,
  view,
  live,
  selected,
  onSelect,
  navigate,
  showConditional,
}: {
  p: PlacedItem;
  view: HmiScreenView;
  live: LiveAccess;
  selected: boolean;
  onSelect: (p: PlacedItem) => void;
  navigate?: { exists: (screen: string) => boolean; open: (screen: string) => void };
  showConditional: boolean;
}) {
  const t = useT();
  const { item } = p;
  const r = rendererOfItem(item);
  const vis = visibilityOf(item, view.tags, live.online, live.cellOf);
  // Like the panel: items hidden by their condition (offline: items that only appear under one) are not drawn,
  // unless asked for; a selected item is always drawn so a link to it shows it.
  const mode = drawModeOf(vis, live.online, showConditional || selected);
  const hidden = mode === 'conditional';
  const shown = r === 'value' || r === 'bar' || item.pictureList ? shownValue(item, view.tags, live.online, live.cellOf, live.staleOf) : undefined;
  const pic = shownPicture(item, view, live.online, live.cellOf);
  const operable = isOperable(item);
  // Only the view changes: a screen-change button never writes to the panel or the PLC.
  const navTo = navigate && item.navigateTo && navigate.exists(item.navigateTo) ? item.navigateTo : undefined;

  // Appearance animation: badge with the current value of the first appearance tag.
  const appRef = refsOf(item, 'appearance')[0];
  const appKey = plcKeyOf(appRef, view.tags);
  const appCell = live.online && appKey ? live.cellOf(appKey) : undefined;
  const appText = live.online && appRef ? (appCell ? applyHmiFormat(appCell.value) : '–') : undefined;

  if (mode === 'skip') return null;
  const pad = r === 'line' ? 4 : 0;
  const style: CSSProperties = {
    left: item.left - pad,
    top: item.top - pad,
    width: Math.max(item.width, 1) + 2 * pad,
    height: Math.max(item.height, 1) + 2 * pad,
    zIndex: p.z,
    fontSize: item.fontSize ?? 13,
    color: item.foreColor,
  };
  const title = [
    shown?.state === 'unmapped' ? t('hmi.unmapped') : shown?.state === 'bad' ? t('hmi.bad', { q: shown.quality ?? '' }) : shown?.state === 'stale' ? t('hmi.stale') : '',
    appText !== undefined && appRef ? t('hmi.appearance', { tag: appRef.tag, value: appText }) : '',
    hidden ? t('hmi.hidden') : '',
    pic?.picture?.missing && pic.name ? t('hmi.picture.missing', { name: pic.name }) : '',
    pic?.picture?.notShown && pic.name ? t('hmi.picture.notShown', { name: pic.name, mime: pic.picture.mime ?? '' }) : '',
    navTo ? t('hmi.navTitle', { name: navTo }) : operable ? t('hmi.inert') : '',
  ]
    .filter(Boolean)
    .join(' · ');

  const cls = [
    'hmi-item',
    `hmi-r-${r}`,
    `hmi-k-${kindOf(item)}`,
    navTo ? 'is-nav' : operable ? 'is-operable' : '',
    hidden ? 'is-panel-hidden' : '',
    shown ? `is-${shown.state}` : '',
    selected ? 'is-selected' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button
      type="button"
      className={cls}
      style={style}
      data-hmi-item={`${p.source}:${item.id}`}
      aria-label={itemAriaLabel(t, item, shown, hidden) + (navTo ? t('hmi.aria.navSuffix', { name: navTo }) : '')}
      aria-pressed={selected}
      title={title || undefined}
      onClick={() => (navTo ? navigate!.open(navTo) : onSelect(p))}
    >
      {pic ? <PictureBody item={item} pic={pic} /> : <ItemBody item={item} r={r} shown={shown} />}
      {hidden && <span className="hmi-hidden-label" aria-hidden="true">{t('hmi.hidden')}</span>}
      {appText !== undefined && (
        <span className="hmi-badge" aria-hidden="true">
          {appText}
        </span>
      )}
      {shown?.state === 'stale' && (
        <span className="hmi-stale-label" aria-hidden="true">
          {t('hmi.stale')}
        </span>
      )}
      {operable && !navTo && (
        <span className="hmi-lock" aria-hidden="true">
          <Icon name="lock" />
        </span>
      )}
    </button>
  );
}

/** Graphic view / graphic I/O field: the picture from the export, else the placeholder with its name. */
function PictureBody({ item, pic }: { item: HmiItem; pic: ShownPicture }) {
  const t = useT();
  const url = pic.picture?.url;
  if (url) {
    return (
      <img
        className="hmi-picture"
        src={url}
        alt=""
        draggable={false}
        style={{ objectFit: item.pictureFit === 'stretch' ? 'fill' : 'contain' }}
      />
    );
  }
  if (!pic.name && item.pictureList) return <span className="hmi-picture-empty" aria-hidden="true" />;
  return (
    <span className="hmi-placeholder hmi-picture-missing" aria-hidden="true">
      <span className="hmi-ph-kind">
        <Icon name="warn" /> {itemKindLabel(t, item)}
      </span>
      <span className="hmi-ph-name">{pic.name ?? item.name}</span>
    </span>
  );
}

function ItemBody({ item, r, shown }: { item: HmiItem; r: ReturnType<typeof rendererOf>; shown?: ShownValue }) {
  const t = useT();
  const bg = item.backColor;
  switch (r) {
    case 'text':
      return (
        <span className="hmi-text" style={{ background: bg }} aria-hidden="true">
          {item.text}
        </span>
      );
    case 'value':
      return (
        <span className="hmi-field" style={{ background: bg }} aria-hidden="true">
          <span className="hmi-val">
            {shown?.state === 'stale' && <Icon name="clock" />}
            {shown?.text}
          </span>
          {item.unit && shown?.state !== 'offline' && <span className="hmi-unit">{item.unit}</span>}
        </span>
      );
    case 'clock':
      return <ClockBody item={item} />;
    case 'button':
      return (
        <span className="hmi-btn" style={{ background: bg }} aria-hidden="true">
          {item.text ?? item.name}
        </span>
      );
    case 'bar':
      // The export carries no bar limits, so no fill is drawn (barFill() would need min / max): the value as a number.
      return (
        <span className={`hmi-bar${item.kind === 'gauge' ? ' hmi-gauge' : ''}`} style={{ background: bg }} aria-hidden="true">
          <span className="hmi-val">{shown?.text}</span>
          {item.unit && shown?.state !== 'offline' && <span className="hmi-unit">{item.unit}</span>}
        </span>
      );
    case 'shape':
      return (
        <span
          className="hmi-shape"
          style={{ background: bg, borderColor: item.foreColor ?? 'transparent', borderRadius: item.kind === 'rectangle' ? 0 : '50%' }}
          aria-hidden="true"
        />
      );
    case 'line':
      return (
        <svg className="hmi-line" width="100%" height="100%" aria-hidden="true">
          <line x1={4} y1={4} x2={4 + item.width} y2={4 + item.height} stroke={item.foreColor ?? 'currentColor'} strokeWidth={2} />
        </svg>
      );
    default:
      return (
        <span className="hmi-placeholder" aria-hidden="true">
          <span className="hmi-ph-kind">{itemKindLabel(t, item)}</span>
          <span className="hmi-ph-name">{item.name}</span>
        </span>
      );
  }
}


/** The panel's clock: local date and time, updated every second. */
function ClockBody({ item }: { item: HmiItem }) {
  const { locale } = useI18n();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <span className="hmi-field hmi-clock" style={{ background: item.backColor }} aria-hidden="true">
      <span className="hmi-val">{formatPanelClock(now, locale === 'sv' ? 'sv-SE' : undefined)}</span>
    </span>
  );
}
