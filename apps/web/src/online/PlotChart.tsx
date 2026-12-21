/**
 * Trend / archive / alarm-capture chart (plain SVG) with data-browser tools (v0.17):
 *  - modes: pointer (cursor line with every trace's value at that time), zoom (drag a box: time, and the values of
 *    the panel when the box is tall enough; a click zooms in, Shift+click out) and pan (drag time and values);
 *  - zoom in / out buttons, mouse wheel (time around the pointer; Shift+wheel: the values of the panel under it);
 *  - undo / redo of zoom and pan, back to the start, value autoscale, grid on/off;
 *  - keyboard: + / − zoom, ← / → pan, Ctrl+Z / Ctrl+Y undo / redo, Home back to the start.
 * The time window is controlled by the page when it passes onTimeWindow (it then loads the data for the window, at
 * full resolution after zooming in); without it the chart zooms within the data it was given.
 */
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type Ref } from 'react';
import type { PlcEvent, SampleSeries } from '@tagzon/api-contract';
import { ticks } from '../alarms/timeline';
import { useI18n } from '../i18n';
import { formatDateTime } from '../util/format';
import { Icon } from '../util/Status';
import {
  boolLane,
  downsample,
  isBoolSeries,
  seriesPaths,
  timeAtX,
  toPoints,
  valueAt,
  valueAtY,
  valueExtent,
  withLiveTail,
  xOf,
  yOf,
  zoomTime,
  zoomValue,
  type Frame,
  type Pt,
} from './trendChart';

const W = 960;
const LEFT = 150;
const RIGHT = 16;
const TOP = 18;
const NUM_H = 110;
const BOOL_H = 30;
const GAP = 12;
const AXIS_H = 28;
const COLORS = ['#1d5fa8', '#b45309', '#6d28d9', '#047857', '#be123c', '#0e7490'];
const DRAG_MIN = 8;

export type PlotMode = 'pointer' | 'zoom' | 'pan';
type YRanges = Record<string, [number, number]>;
interface View {
  t0: number;
  t1: number;
  y: YRanges;
}
interface Drag {
  kind: 'zoom' | 'pan';
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  panel?: string;
  start: View;
}

export function TrendChart({
  ref,
  series,
  tails,
  t0,
  t1,
  events,
  locale,
  title,
  onTimeWindow,
}: {
  ref?: Ref<SVGSVGElement>;
  series: SampleSeries[];
  /** Live points per key (added after the recorded samples). */
  tails?: Map<string, Pt[]>;
  t0: number;
  t1: number;
  events: PlcEvent[];
  locale: string;
  title: string;
  /** The page loads data for the window the user zoomed / panned to; without it the chart zooms on its own. */
  onTimeWindow?: (t0: number, t1: number) => void;
}) {
  const { t } = useI18n();
  const [own, setOwn] = useState<[number, number] | null>(null);
  const [yMan, setYMan] = useState<YRanges>({});
  const [mode, setMode] = useState<PlotMode>('pointer');
  const [grid, setGrid] = useState(true);
  const [cursorT, setCursorT] = useState<number | null>(null);
  const [cursorY, setCursorY] = useState<number | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [preview, setPreview] = useState<View | null>(null);
  const [past, setPast] = useState<View[]>([]);
  const [future, setFuture] = useState<View[]>([]);
  const svgEl = useRef<SVGSVGElement | null>(null);
  const wheelCommit = useRef<number | undefined>(undefined);

  const base: View = { t0: onTimeWindow ? t0 : (own?.[0] ?? t0), t1: onTimeWindow ? t1 : (own?.[1] ?? t1), y: yMan };
  const view = preview ?? base;
  const x0 = LEFT;
  const x1 = W - RIGHT;

  const setRef = (el: SVGSVGElement | null) => {
    svgEl.current = el;
    if (typeof ref === 'function') ref(el);
    else if (ref) (ref as { current: SVGSVGElement | null }).current = el;
  };

  /** Make v the shown view; record the previous one for undo. */
  const apply = (v: View, record = true) => {
    if (record) {
      setPast((p) => [...p.slice(-49), base]);
      setFuture([]);
    }
    setPreview(null);
    setYMan(v.y);
    if (v.t0 !== base.t0 || v.t1 !== base.t1) {
      if (onTimeWindow) onTimeWindow(Math.round(v.t0), Math.round(v.t1));
      else setOwn([v.t0, v.t1]);
    }
  };
  const undo = () => {
    const prev = past[past.length - 1];
    if (!prev) return;
    setPast(past.slice(0, -1));
    setFuture((f) => [base, ...f]);
    apply(prev, false);
  };
  const redo = () => {
    const next = future[0];
    if (!next) return;
    setFuture(future.slice(1));
    setPast((p) => [...p, base]);
    apply(next, false);
  };
  const toStart = () => {
    const first = past[0];
    if (!first) return;
    setFuture([]);
    setPast([]);
    apply(first, false);
  };
  const zoomBy = (factor: number, center?: number) => {
    const [a, b] = zoomTime(view.t0, view.t1, factor, center);
    apply({ ...view, t0: a, t1: b });
  };
  const panBy = (fraction: number) => {
    const d = (view.t1 - view.t0) * fraction;
    apply({ ...view, t0: view.t0 + d, t1: view.t1 + d });
  };

  // geometry
  const panels = series.map((s) => {
    const bool = isBoolSeries(s);
    const pts = downsample(withLiveTail(toPoints(s), tails?.get(s.key) ?? [], view.t0), view.t0, view.t1, x1 - x0);
    // the cursor readout uses every point (not the pixel-downsampled ones)
    return { s, bool, pts, h: bool ? BOOL_H : NUM_H };
  });
  let y = TOP;
  const placed = panels.map((p, i) => {
    const top = y;
    y += p.h + GAP;
    const [aMin, aMax] = p.bool ? [0, 1] : valueExtent(p.pts);
    const [vMin, vMax] = !p.bool && view.y[p.s.key] ? view.y[p.s.key]! : [aMin, aMax];
    const f: Frame = { t0: view.t0, t1: view.t1, x0, x1, yTop: top, yBottom: top + p.h, vMin, vMax };
    return { ...p, top, f, color: COLORS[i % COLORS.length]!, manual: !!view.y[p.s.key] };
  });
  const height = y + AXIS_H;
  const tk = ticks(view.t0, view.t1, 6);
  const span = view.t1 - view.t0;
  const fmtTick = (ms: number) => {
    const d = new Date(ms);
    return span > 36 * 3600_000
      ? d.toLocaleDateString(locale, { day: 'numeric', month: 'short' }) + ' ' + d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
      : d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', ...(span <= 15 * 60_000 ? { second: '2-digit' } : {}) });
  };
  const timeFrame: Frame = { t0: view.t0, t1: view.t1, x0, x1, yTop: 0, yBottom: 0, vMin: 0, vMax: 1 };
  const raised = events.filter((e) => e.state === 'raised' && Date.parse(e.sourceTime) >= view.t0 && Date.parse(e.sourceTime) <= view.t1);
  const fmtNum = (v: number) => (Math.abs(v) >= 1000 ? Math.round(v).toLocaleString(locale) : (Math.round(v * 100) / 100).toLocaleString(locale));
  const now = Date.now();

  // pointer -> SVG coordinates
  const toSvg = (clientX: number, clientY: number) => {
    const r = svgEl.current?.getBoundingClientRect();
    if (!r || !r.width) return { x: 0, y: 0 };
    return { x: ((clientX - r.left) * W) / r.width, y: ((clientY - r.top) * height) / r.height };
  };
  const panelAt = (py: number) => placed.find((p) => py >= p.top && py <= p.top + p.h);
  const inPlot = (px: number, py: number) => px >= x0 && px <= x1 && py >= TOP - 4 && py <= height - AXIS_H;

  const onPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (mode === 'pointer' || e.button !== 0) return;
    const { x, y: py } = toSvg(e.clientX, e.clientY);
    if (!inPlot(x, py)) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ kind: mode, x0: x, y0: py, x1: x, y1: py, panel: panelAt(py)?.s.key, start: base });
  };
  const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const { x, y: py } = toSvg(e.clientX, e.clientY);
    if (!drag) {
      const inside = inPlot(x, py);
      setCursorT(inside ? timeAtX(timeFrame, x) : null);
      setCursorY(inside ? py : null);
      return;
    }
    const d = { ...drag, x1: x, y1: py };
    setDrag(d);
    if (d.kind === 'pan') {
      const dt = ((d.x0 - x) / (x1 - x0)) * (d.start.t1 - d.start.t0);
      const yy = { ...d.start.y };
      const p = placed.find((q) => q.s.key === d.panel);
      if (p && !p.bool) {
        const [lo, hi] = d.start.y[p.s.key] ?? [p.f.vMin, p.f.vMax];
        const dv = ((py - d.y0) / p.h) * (hi - lo);
        yy[p.s.key] = [lo + dv, hi + dv];
      }
      setPreview({ t0: d.start.t0 + dt, t1: d.start.t1 + dt, y: yy });
    }
  };
  const onPointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!drag) return;
    const d = drag;
    setDrag(null);
    if (d.kind === 'pan') {
      if (preview) apply(preview);
      return;
    }
    const w = Math.abs(d.x1 - d.x0);
    const h = Math.abs(d.y1 - d.y0);
    if (w < DRAG_MIN && h < DRAG_MIN) {
      // a click in zoom mode: in, or out with Shift
      zoomBy(e.shiftKey ? 2 : 0.5, timeAtX(timeFrame, d.x0));
      return;
    }
    const next: View = { ...base, y: { ...base.y } };
    if (w >= DRAG_MIN) {
      const a = timeAtX(timeFrame, Math.max(x0, Math.min(d.x0, d.x1)));
      const b = timeAtX(timeFrame, Math.min(x1, Math.max(d.x0, d.x1)));
      [next.t0, next.t1] = zoomTime(a, b, 1);
    }
    const p = placed.find((q) => q.s.key === d.panel);
    if (p && !p.bool && h >= DRAG_MIN) {
      const lo = valueAtY(p.f, Math.min(p.top + p.h, Math.max(d.y0, d.y1)));
      const hi = valueAtY(p.f, Math.max(p.top, Math.min(d.y0, d.y1)));
      if (hi > lo) next.y[p.s.key] = [lo, hi];
    }
    apply(next);
  };

  // wheel: time around the pointer, Shift: values of the panel under it (committed after the wheel stops)
  const latest = useRef({ view, base, placed, timeFrame, apply });
  latest.current = { view, base, placed, timeFrame, apply };
  useEffect(() => {
    const el = svgEl.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const r = el.getBoundingClientRect();
      const px = ((e.clientX - r.left) * W) / r.width;
      const py = ((e.clientY - r.top) * el.viewBox.baseVal.height) / r.height;
      const L = latest.current;
      if (px < x0 || px > x1) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 0.8 : 1.25;
      let next: View;
      if (e.shiftKey) {
        const p = L.placed.find((q) => py >= q.top && py <= q.top + q.h);
        if (!p || p.bool) return;
        next = { ...L.view, y: { ...L.view.y, [p.s.key]: zoomValue(p.f.vMin, p.f.vMax, factor, valueAtY(p.f, py)) } };
      } else {
        const [a, b] = zoomTime(L.view.t0, L.view.t1, factor, timeAtX(L.timeFrame, px));
        next = { ...L.view, t0: a, t1: b };
      }
      setPreview(next);
      window.clearTimeout(wheelCommit.current);
      wheelCommit.current = window.setTimeout(() => latest.current.apply(next), 350);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => window.clearTimeout(wheelCommit.current), []);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    const k = e.key;
    if (k === '+' || k === '=') zoomBy(0.5);
    else if (k === '-' || k === '_') zoomBy(2);
    else if (k === 'ArrowLeft') panBy(-0.1);
    else if (k === 'ArrowRight') panBy(0.1);
    else if (k === 'Home') toStart();
    else if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'z') e.shiftKey ? redo() : undo();
    else if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'y') redo();
    else return;
    e.preventDefault();
  };

  const box =
    drag?.kind === 'zoom' && (Math.abs(drag.x1 - drag.x0) >= DRAG_MIN || Math.abs(drag.y1 - drag.y0) >= DRAG_MIN)
      ? (() => {
          const p = placed.find((q) => q.s.key === drag.panel);
          const tall = p && !p.bool && Math.abs(drag.y1 - drag.y0) >= DRAG_MIN;
          const wide = Math.abs(drag.x1 - drag.x0) >= DRAG_MIN;
          const bx0 = wide ? Math.max(x0, Math.min(drag.x0, drag.x1)) : x0;
          const bx1 = wide ? Math.min(x1, Math.max(drag.x0, drag.x1)) : x1;
          const by0 = tall ? Math.max(p.top, Math.min(drag.y0, drag.y1)) : TOP - 4;
          const by1 = tall ? Math.min(p.top + p.h, Math.max(drag.y0, drag.y1)) : height - AXIS_H;
          return { x: bx0, y: by0, w: bx1 - bx0, h: by1 - by0 };
        })()
      : null;
  const cursorX = cursorT !== null && !drag ? xOf(timeFrame, cursorT) : null;
  const readout =
    cursorT !== null && !drag
      ? placed.map((p) => {
          const v = valueAt(withLiveTail(toPoints(p.s), tails?.get(p.s.key) ?? [], -Infinity), cursorT);
          // the dot on the trace at the cursor time (where the value is known)
          const dotY = typeof v === 'number' ? (p.bool ? (v ? p.top + 4 : p.top + p.h - 4) : v >= p.f.vMin && v <= p.f.vMax ? yOf(p.f, v) : undefined) : undefined;
          return { key: p.s.key, label: p.s.label, color: p.color, dotY, v: v === undefined ? '–' : v === null ? t('online.plot.bad') : p.bool ? (v ? '1' : '0') : fmtNum(v) };
        })
      : [];
  // coordinates at the pointer: its time, and the value at its height in the panel under it
  const hover = cursorY !== null ? panelAt(cursorY) : undefined;
  const hoverValue = hover && !hover.bool && cursorY !== null ? fmtNum(valueAtY(hover.f, cursorY)) : undefined;
  const fmtCursorTime = (ms: number) => {
    const d = new Date(ms);
    const time = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    return span > 20 * 3600_000 ? `${d.toLocaleDateString(locale, { day: 'numeric', month: 'short' })} ${time}` : time;
  };
  const TIP_W = 210;
  const tipLines = readout.length ? [fmtCursorTime(cursorT!), ...readout.map((r) => `${r.label.length > 18 ? r.label.slice(0, 17) + '…' : r.label}: ${r.v}`)] : [];
  const tipH = tipLines.length * 14 + 8;
  const tipX = cursorX !== null ? (cursorX + 12 + TIP_W > x1 ? cursorX - 12 - TIP_W : cursorX + 12) : 0;
  const tipY = cursorY !== null ? Math.max(TOP, Math.min(height - AXIS_H - tipH, cursorY + 12)) : 0;

  return (
    <div className="trend-plot" tabIndex={0} onKeyDown={onKey} aria-label={t('online.plot.keys')}>
      <div className="row wrap plot-tools" role="toolbar" aria-label={t('online.plot.tools')}>
        <div className="seg" role="group" aria-label={t('online.plot.mode')}>
          {(['pointer', 'zoom', 'pan'] as const).map((m) => (
            <button key={m} type="button" className="seg-btn" aria-pressed={mode === m} title={t(`online.plot.mode.${m}.title`)} onClick={() => setMode(m)}>
              {t(`online.plot.mode.${m}`)}
            </button>
          ))}
        </div>
        <button type="button" className="btn btn-small" onClick={() => zoomBy(0.5)} title={t('online.plot.zoomIn')} aria-label={t('online.plot.zoomIn')}>
          <Icon name="plus" />
        </button>
        <button type="button" className="btn btn-small" onClick={() => zoomBy(2)} title={t('online.plot.zoomOut')} aria-label={t('online.plot.zoomOut')}>
          <Icon name="minus" />
        </button>
        <button type="button" className="btn btn-small" onClick={() => panBy(-0.25)} title={t('online.plot.panLeft')} aria-label={t('online.plot.panLeft')}>
          ←
        </button>
        <button type="button" className="btn btn-small" onClick={() => panBy(0.25)} title={t('online.plot.panRight')} aria-label={t('online.plot.panRight')}>
          →
        </button>
        <button type="button" className="btn btn-small" onClick={undo} disabled={!past.length}>
          {t('online.plot.undo')}
        </button>
        <button type="button" className="btn btn-small" onClick={redo} disabled={!future.length}>
          {t('online.plot.redo')}
        </button>
        <button type="button" className="btn btn-small" onClick={toStart} disabled={!past.length}>
          {t('online.plot.start')}
        </button>
        <button type="button" className="btn btn-small" onClick={() => apply({ ...base, y: {} })} disabled={!Object.keys(base.y).length}>
          {t('online.plot.autoscale')}
        </button>
        <button type="button" className="btn btn-small" aria-pressed={grid} onClick={() => setGrid(!grid)}>
          {t('online.plot.grid')}
        </button>
      </div>
      <div className={`trend-chart-wrap plot-mode-${mode}`}>
        <svg
          ref={setRef}
          className="trend-chart"
          xmlns="http://www.w3.org/2000/svg"
          viewBox={`0 0 ${W} ${height}`}
          width="100%"
          role="img"
          aria-label={t('online.trend.chartLabel', { labels: title })}
          fontFamily="system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif"
          fontSize={11}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => (setDrag(null), setPreview(null))}
          onPointerLeave={() => !drag && (setCursorT(null), setCursorY(null))}
        >
          <defs>
            {placed.map((p) => (
              <clipPath key={p.s.key} id={`clip-${encodeURIComponent(p.s.key).replace(/[^\w-]/g, '_')}`}>
                <rect x={x0} y={p.top} width={x1 - x0} height={p.h} />
              </clipPath>
            ))}
          </defs>
          <rect x={0} y={0} width={W} height={height} fill="#ffffff" className="tc-bg" />
          {grid &&
            tk.times.map((tm) => <line key={tm} x1={xOf(timeFrame, tm)} x2={xOf(timeFrame, tm)} y1={TOP - 4} y2={height - AXIS_H + 2} stroke="#e2e5ea" className="tc-grid" />)}
          {placed.map((p) => {
            const label = p.s.label.length > 22 ? `${p.s.label.slice(0, 21)}…` : p.s.label;
            const clip = `url(#clip-${encodeURIComponent(p.s.key).replace(/[^\w-]/g, '_')})`;
            if (p.bool) {
              const lane = boolLane(p.pts, timeFrame, p.top + 4, p.top + p.h - 4, Math.min(view.t1, now));
              return (
                <g key={p.s.key}>
                  <text x={8} y={p.top + p.h / 2 + 4} fill="#15191f" className="tc-label">
                    {label}
                  </text>
                  <text x={LEFT - 8} y={p.top + 12} textAnchor="end" fill="#535b67" fontSize={9} className="tc-muted">
                    1
                  </text>
                  <text x={LEFT - 8} y={p.top + p.h - 4} textAnchor="end" fill="#535b67" fontSize={9} className="tc-muted">
                    0
                  </text>
                  <rect x={x0} y={p.top} width={x1 - x0} height={p.h} fill="none" stroke="#c9ced6" className="tc-frame" />
                  <g clipPath={clip}>
                    {lane.fill && <path d={lane.fill} fill={p.color} fillOpacity={0.22} />}
                    {lane.pulses && <path d={lane.pulses} stroke={p.color} strokeWidth={1.5} />}
                    {lane.step && <path d={lane.step} fill="none" stroke={p.color} strokeWidth={2} />}
                  </g>
                  {p.pts.length === 0 && (
                    <text x={(x0 + x1) / 2} y={p.top + p.h / 2 + 4} textAnchor="middle" fill="#535b67" className="tc-muted">
                      {t('online.trend.noData')}
                    </text>
                  )}
                </g>
              );
            }
            const { f } = p;
            // a value holds until the next one: the last runs on to now (or the window's end)
            const paths = seriesPaths(p.pts, f, Math.min(view.t1, now));
            const vt = [f.vMin + (f.vMax - f.vMin) * 0.05, (f.vMin + f.vMax) / 2, f.vMax - (f.vMax - f.vMin) * 0.05];
            return (
              <g key={p.s.key}>
                <text x={8} y={p.top + 14} fill="#15191f" className="tc-label">
                  {label}
                </text>
                {p.manual && (
                  <text x={8} y={p.top + 28} fill="#535b67" fontSize={9} className="tc-muted">
                    {t('online.plot.manualScale')}
                  </text>
                )}
                {vt.map((v) => (
                  <g key={v}>
                    {grid && <line x1={x0} x2={x1} y1={yOf(f, v)} y2={yOf(f, v)} stroke="#eef0f3" className="tc-grid" />}
                    <text x={LEFT - 8} y={yOf(f, v) + 3} textAnchor="end" fill="#535b67" fontSize={9} className="tc-muted">
                      {fmtNum(v)}
                    </text>
                  </g>
                ))}
                <rect x={x0} y={p.top} width={x1 - x0} height={p.h} fill="none" stroke="#c9ced6" className="tc-frame" />
                <g clipPath={clip}>
                  {paths.band && <path d={paths.band} fill={p.color} fillOpacity={0.18} stroke="none" />}
                  {paths.line && <path d={paths.line} fill="none" stroke={p.color} strokeWidth={1.8} strokeLinejoin="round" />}
                </g>
                {p.pts.length === 0 && (
                  <text x={(x0 + x1) / 2} y={p.top + p.h / 2} textAnchor="middle" fill="#535b67" className="tc-muted">
                    {t('online.trend.noData')}
                  </text>
                )}
              </g>
            );
          })}
          {raised.map((e) => {
            const x = xOf(timeFrame, Date.parse(e.sourceTime));
            return (
              <g key={e.seq} className="tc-alarm">
                <title>
                  {formatDateTime(e.sourceTime, locale)} {e.id} {e.text}
                </title>
                <line x1={x} x2={x} y1={TOP - 6} y2={height - AXIS_H} stroke="#b3261e" strokeDasharray="3 3" strokeWidth={1} />
                <path d={`M ${x - 5} ${TOP - 12} L ${x + 5} ${TOP - 12} L ${x} ${TOP - 4} Z`} fill="#b3261e" />
              </g>
            );
          })}
          {cursorX !== null && (
            <g className="tc-cursor" pointerEvents="none">
              <line x1={cursorX} x2={cursorX} y1={TOP - 4} y2={height - AXIS_H} stroke="#15191f" strokeWidth={1} strokeDasharray="2 2" />
              {hover && cursorY !== null && <line x1={x0} x2={x1} y1={cursorY} y2={cursorY} stroke="#15191f" strokeWidth={1} strokeDasharray="2 2" />}
              {/* time on the time axis */}
              <rect x={Math.min(x1 - 120, Math.max(x0, cursorX - 60))} y={height - AXIS_H + 3} width={120} height={18} rx={3} fill="#15191f" />
              <text x={Math.min(x1 - 60, Math.max(x0 + 60, cursorX))} y={height - AXIS_H + 16} textAnchor="middle" fill="#ffffff" fontSize={10}>
                {fmtCursorTime(cursorT!)}
              </text>
              {/* value at the pointer's height on the value axis of that panel */}
              {hoverValue !== undefined && cursorY !== null && (
                <>
                  <rect x={LEFT - 70} y={cursorY - 9} width={66} height={18} rx={3} fill="#15191f" />
                  <text x={LEFT - 8} y={cursorY + 4} textAnchor="end" fill="#ffffff" fontSize={10}>
                    {hoverValue}
                  </text>
                </>
              )}
              {readout.map((r) => r.dotY !== undefined && <circle key={r.key} cx={cursorX} cy={r.dotY} r={3.5} fill="#ffffff" stroke={r.color} strokeWidth={2} />)}
              {mode === 'pointer' && tipLines.length > 0 && (
                <g>
                  <rect x={tipX} y={tipY} width={TIP_W} height={tipH} rx={4} fill="#ffffff" fillOpacity={0.95} stroke="#c9ced6" />
                  {tipLines.map((line, i) => (
                    <text key={i} x={tipX + 8} y={tipY + 16 + i * 14} fill={i === 0 ? '#15191f' : readout[i - 1]!.color} fontSize={11} fontWeight={i === 0 ? 600 : 400}>
                      {line}
                    </text>
                  ))}
                </g>
              )}
            </g>
          )}
          {box && <rect x={box.x} y={box.y} width={Math.max(0, box.w)} height={Math.max(0, box.h)} fill="#1d5fa8" fillOpacity={0.12} stroke="#1d5fa8" strokeDasharray="4 2" />}
          {tk.times.map((tm) => (
            <text key={tm} x={xOf(timeFrame, tm)} y={height - AXIS_H + 16} textAnchor="middle" fill="#535b67" fontSize={10} className="tc-muted">
              {fmtTick(tm)}
            </text>
          ))}
        </svg>
      </div>
      <div className="small plot-readout" aria-live="off">
        {readout.length > 0 ? (
          <>
            <span className="mono">{formatDateTime(new Date(cursorT!).toISOString(), locale)}</span>
            {readout.map((r) => (
              <span key={r.key} className="plot-readout-item">
                <span className="plot-swatch" style={{ background: r.color }} aria-hidden="true" /> {r.label}: <span className="mono">{r.v}</span>
              </span>
            ))}
          </>
        ) : (
          <span className="muted">{t(`online.plot.hint.${mode}`)}</span>
        )}
      </div>
      <p className="small muted trend-legend">
        <span aria-hidden="true" className="legend-alarm">
          ▼
        </span>{' '}
        {t('online.trend.legendAlarm')} · {t('online.trend.legendBand')}
      </p>
    </div>
  );
}
