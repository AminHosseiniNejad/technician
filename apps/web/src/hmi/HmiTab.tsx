/**
 * HMI tab (v0.7): the version's WinCC Comfort screens, drawn read-only, with live values when Online is on.
 * URL: ?device=<name>&screen=<name>&item=<id> (item selects and highlights; "template:<id>" for template items).
 * Nothing on this tab can operate the panel or write to the PLC.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { useHmiDevices, useHmiScreen, useOnlineConfig } from '../api/hooks';
import { useT } from '../i18n';
import { LiveContext, type LiveCtx } from '../online/LiveContext';
import { onlineReady, useLiveValues } from '../online/useLive';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';
import { HmiCanvas } from './HmiCanvas';
import { HmiItemPanel } from './HmiItemPanel';
import { clampZoom, findPlaced, fitScale, groupScreens, isTemplateScreen, itemParam, nativeSize, placeItems, zoomStep, type PlacedItem } from './hmiUtil';

export function HmiTab() {
  const t = useT();
  const { machineId = '', versionId = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const devices = useHmiDevices(versionId);
  const list = devices.data ?? [];
  const device = list.find((d) => d.name === params.get('device')) ?? list[0];
  const groups = useMemo(() => groupScreens(device?.screens ?? []), [device]);
  const firstScreen = groups[0]?.screens[0]?.name;
  const screenName = params.get('screen') ?? (device?.screens.some((s) => s.name === device.startScreen && !isTemplateScreen(s)) ? device.startScreen : firstScreen);
  const view = useHmiScreen(versionId, device?.name, screenName);
  const [showList, setShowList] = useState(false);
  // Screen-change buttons navigate like on the panel; 'inspect' makes every click open the item's details instead.
  const [navMode, setNavMode] = useState(true);
  // Items with a visibility animation: hidden like on the panel unless their condition is met, or shown on request.
  const [showConditional, setShowConditional] = useState(false);

  // Online (R3, read-only): same rules as the code viewer; subscribes to the screen's liveKeys only.
  const config = useOnlineConfig(machineId);
  const ready = onlineReady(config.data);
  const [onlineOn, setOnlineOn] = useState(false);
  const on = ready && onlineOn;
  const liveKeys = useMemo(() => view.data?.liveKeys ?? [], [view.data]);
  const liveState = useLiveValues(machineId, liveKeys, on);
  const samplingMs = config.data?.samplingMs ?? 1000;
  const liveCtx = useMemo<LiveCtx>(() => ({ on, samplingMs, state: liveState, keyOf: () => undefined }), [on, samplingMs, liveState]);
  const liveLost = on && !!liveState.status && liveState.status.state !== 'connected';

  // Zoom: fit the width by default; tablets can also pinch-zoom the page and scroll the stage.
  const scrollRef = useRef<HTMLDivElement>(null);
  const [avail, setAvail] = useState(0);
  const [zoom, setZoom] = useState<'fit' | number>('fit');
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => setAvail(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [view.data]);
  const native = view.data ? nativeSize(view.data) : { width: device?.width ?? 800, height: device?.height ?? 480 };
  const scale = zoom === 'fit' ? fitScale(avail, native.width) : zoom;

  // Selection lives in the URL so tag-card links can open an item highlighted.
  const placed = useMemo(() => (view.data ? placeItems(view.data) : []), [view.data]);
  const selected = findPlaced(placed, params.get('item'));
  const setParam = useCallback(
    (patch: Record<string, string | null>, replace = true) => {
      const next = new URLSearchParams(params);
      for (const [k, v] of Object.entries(patch)) {
        if (v === null) next.delete(k);
        else next.set(k, v);
      }
      setParams(next, { replace });
    },
    [params, setParams],
  );
  const select = (p: PlacedItem) => setParam({ item: itemParam(p) });
  const closeItem = useCallback(() => setParam({ item: null }), [setParam]);
  const openScreen = (name: string) => {
    setParam({ device: device?.name ?? null, screen: name, item: null }, false);
    setShowList(false);
  };

  // A deep-linked item scrolls into view once the screen has loaded.
  const itemId = params.get('item');
  useEffect(() => {
    if (!itemId || !selected) return;
    const el = scrollRef.current?.querySelector<HTMLElement>(`[data-hmi-item="${CSS.escape(`${selected.source}:${selected.item.id}`)}"]`);
    el?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [itemId, view.data]); // eslint-disable-line react-hooks/exhaustive-deps

  if (devices.isPending) return <Loading />;
  if (devices.isError) return <ErrorBox error={devices.error} onRetry={() => devices.refetch()} />;
  if (!device) return <Empty>{t('hmi.noDevices')}</Empty>;

  const screenExists = (name: string) => device.screens.some((s) => s.name === name && !isTemplateScreen(s));

  return (
    <LiveContext.Provider value={liveCtx}>
      <div className={`hmi-layout${selected ? ' has-sheet' : ''}${showList ? ' show-list' : ''}`}>
        <aside className="hmi-side" aria-label={t('hmi.screens')}>
          {list.length > 1 && (
            <label className="field">
              <span>{t('hmi.device')}</span>
              <select value={device.name} onChange={(e) => setParam({ device: e.target.value, screen: null, item: null }, false)}>
                {list.map((d) => (
                  <option key={d.name} value={d.name}>
                    {d.name}
                    {d.deviceType ? ` (${d.deviceType})` : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="hmi-device">
            <strong>{device.name}</strong>
            <div className="small muted">
              {[device.deviceType, device.width && device.height ? t('hmi.deviceInfo', { w: device.width, h: device.height }) : '', t('hmi.tagCount', { n: device.tagCount })]
                .filter(Boolean)
                .join(' · ')}
            </div>
            {device.orderNumber && <div className="small mono muted">{device.orderNumber}</div>}
            {device.unresolvedTagCount > 0 && (
              <p className="small notice notice-warn">
                <Icon name="warn" /> {t('hmi.unresolved', { n: device.unresolvedTagCount })}
              </p>
            )}
          </div>
          {groups.length === 0 ? (
            <Empty>{t('hmi.noScreens')}</Empty>
          ) : (
            groups.map((g) => (
              <nav key={g.folder} aria-label={g.folder || t('hmi.rootFolder')}>
                <h2 className="side-heading">{g.folder || t('hmi.rootFolder')}</h2>
                <ul className="hmi-screen-list">
                  {g.screens.map((s) => (
                    <li key={s.name}>
                      <button type="button" className="hmi-screen-link" aria-current={s.name === screenName ? 'page' : undefined} onClick={() => openScreen(s.name)}>
                        {s.number !== undefined && <span className="mono muted">{s.number}</span>}
                        <span className="hmi-screen-name">{s.name}</span>
                        {s.name === device.startScreen && <span className="chip chip-small">{t('hmi.startScreen')}</span>}
                        <span className="small muted">{t('hmi.screenCount', { n: s.itemCount })}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </nav>
            ))
          )}
        </aside>

        <section className="hmi-main">
          <div className="online-bar">
            <button type="button" className="btn btn-small hmi-list-toggle" aria-expanded={showList} onClick={() => setShowList(!showList)}>
              {t('hmi.showList')}
            </button>
            {ready && (
              <button type="button" className={`btn btn-small btn-online${on ? ' is-on' : ''}`} aria-pressed={on} onClick={() => setOnlineOn(!onlineOn)}>
                <span className="status-dot" aria-hidden="true" /> {t('online.toggle')}: {on ? t('online.toggleOn') : t('online.toggleOff')}
              </button>
            )}
            <button
              type="button"
              className="btn btn-small"
              aria-pressed={navMode}
              title={t(navMode ? 'hmi.navMode.onTitle' : 'hmi.navMode.offTitle')}
              onClick={() => setNavMode(!navMode)}
            >
              {t('hmi.navMode')}: {t(navMode ? 'hmi.navMode.on' : 'hmi.navMode.off')}
            </button>
            <button
              type="button"
              className="btn btn-small"
              aria-pressed={showConditional}
              title={t('hmi.conditional.title')}
              onClick={() => setShowConditional(!showConditional)}
            >
              {t('hmi.conditional')}: {t(showConditional ? 'hmi.conditional.on' : 'hmi.conditional.off')}
            </button>
            {on && <span className="small muted">{t('online.subscribed', { n: liveKeys.length })}</span>}
            <div className="hmi-zoom" role="group" aria-label={t('hmi.zoom')}>
              <button type="button" className="btn btn-small" onClick={() => setZoom(zoomStep(scale, -1))} aria-label={t('hmi.zoom.out')} title={t('hmi.zoom.out')}>
                <Icon name="minus" />
              </button>
              <span className="small mono" aria-live="polite">
                {t('hmi.zoom.pct', { pct: Math.round(scale * 100) })}
              </span>
              <button type="button" className="btn btn-small" onClick={() => setZoom(zoomStep(scale, 1))} aria-label={t('hmi.zoom.in')} title={t('hmi.zoom.in')}>
                <Icon name="plus" />
              </button>
              <button type="button" className="btn btn-small" aria-pressed={zoom === 'fit'} onClick={() => setZoom('fit')}>
                {t('hmi.zoom.fit')}
              </button>
              <button type="button" className="btn btn-small" aria-pressed={zoom !== 'fit' && scale === 1} onClick={() => setZoom(clampZoom(1))}>
                {t('hmi.zoom.actual')}
              </button>
            </div>
          </div>
          {on && (
            <div className="notice notice-info online-banner" role="note">
              <Icon name="lock" />
              <div>
                <strong>{t('online.readOnly')}</strong>
                <div className="small">
                  {t('online.samplingNote')} {t('online.samplingIs', { ms: samplingMs })}
                </div>
              </div>
            </div>
          )}
          {liveLost && (
            <p className="notice notice-warn small" role="status">
              <Icon name="warn" /> {t('online.lost')}
            </p>
          )}
          <h2 className="hmi-title">
            {view.data?.screen.number !== undefined && <span className="mono muted">{view.data.screen.number} </span>}
            {screenName}
            {view.data?.template && <span className="small muted"> · {view.data.template.name}</span>}
          </h2>
          <div className="hmi-scroll" ref={scrollRef}>
            {!screenName ? (
              <p className="muted">{t('hmi.selectScreen')}</p>
            ) : view.isPending ? (
              <Loading />
            ) : view.isError ? (
              <ErrorBox error={view.error} onRetry={() => view.refetch()} />
            ) : (
              <HmiCanvas
                view={view.data}
                scale={scale}
                selected={selected}
                onSelect={select}
                navigate={navMode ? { exists: screenExists, open: openScreen } : undefined}
                showConditional={showConditional}
              />
            )}
          </div>
          <p className="hmi-note small" role="note">
            <Icon name="lock" /> {t('hmi.note')}
          </p>
        </section>

        {selected && view.data && (
          <HmiItemPanel
            machineId={machineId}
            versionId={versionId}
            view={view.data}
            placed={selected}
            screenExists={screenExists}
            onClose={closeItem}
            onOpenScreen={openScreen}
          />
        )}
      </div>
    </LiveContext.Provider>
  );
}
