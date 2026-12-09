import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { OnlineConfig, PlcEvent, SampleSeries } from '@technician/api-contract';
import { api } from '../api/client';
import { qk, usePlcEvents, useSamples, useTrends } from '../api/hooks';
import { ticks } from '../alarms/timeline';
import { useI18n, type MessageKey } from '../i18n';
import { useOpenEntryForm } from '../logbook/EntryForm';
import { xrefLink } from '../logbook/links';
import { downloadUrl } from '../util/download';
import { formatDateTime } from '../util/format';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';
import { useParamState } from './OnlineTab';
import { boolLane, downsample, fileSafe, isBoolSeries, RANGES, seriesPaths, toPoints, valueExtent, xOf, yOf, type Frame, type RangeId } from './trendChart';
import { svgToPngFile } from './svgPng';
import { xrefHref } from './WatchTablesView';

const RANGE_LABEL: Record<RangeId, MessageKey> = { '10m': 'online.range.10m', '1h': 'online.range.1h', '24h': 'online.range.24h', '7d': 'online.range.7d' };
const REFRESH: Record<RangeId, number> = { '10m': 5_000, '1h': 10_000, '24h': 60_000, '7d': 300_000 };
const COLORS = ['#1d5fa8', '#b45309', '#6d28d9', '#047857', '#be123c', '#0e7490'];

/** "Trender": recorded samples of chosen keys as plain SVG, with PLC alarm markers. */
export function TrendsView({ machineId, versionId, config }: { machineId: string; versionId: string; config: OnlineConfig }) {
  const { t, locale } = useI18n();
  const defs = useTrends(machineId);
  const qc = useQueryClient();
  const [params, set] = useParamState();
  const range = (RANGES.find((r) => r.id === params.get('range'))?.id ?? '1h') as RangeId;
  const rangeMs = RANGES.find((r) => r.id === range)!.ms;
  // End of the shown window: absent = now (live tail).
  const endParam = params.get('end');
  const live = !endParam;
  const [anchor, setAnchor] = useState(() => Date.now());
  const end = live ? anchor : Number(endParam);
  const keys = useMemo(() => (params.get('keys') ?? '').split(',').filter(Boolean), [params]);
  const selected = keys.length ? keys : (defs.data ?? []).slice(0, 3).map((d) => d.key);

  // Live tail: the window slides with each refetch.
  const from = new Date(end - rangeMs).toISOString();
  const to = new Date(end).toISOString();
  const q = useMemo(() => ({ keys: selected, from, to, maxPoints: 1200 }), [selected.join(','), from, to]); // eslint-disable-line react-hooks/exhaustive-deps
  const samples = useSamples(machineId, q, { refetchMs: live ? REFRESH[range] : undefined });
  const events = usePlcEvents(machineId, { kind: 'alarm', from, to, limit: 500 }, live ? REFRESH[range] : undefined);
  // Move the live window forward on every refresh tick.
  useRefreshAnchor(live, REFRESH[range], setAnchor);

  const del = useMutation({
    mutationFn: (id: string) => api.deleteTrend(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.trends(machineId) }),
  });
  const toggleKey = (k: string) => {
    const next = selected.includes(k) ? selected.filter((x) => x !== k) : [...selected, k];
    set({ keys: next.join(',') || undefined });
  };
  const step = (dir: -1 | 1) => {
    const e = end + dir * rangeMs;
    set({ end: e >= Date.now() - 1000 ? undefined : String(e) });
    if (e >= Date.now() - 1000) setAnchor(Date.now());
  };

  const svgRef = useRef<SVGSVGElement>(null);
  const openForm = useOpenEntryForm();
  const [saving, setSaving] = useState(false);
  const labels = (samples.data ?? []).map((s) => s.label);
  const saveToLog = async () => {
    if (!svgRef.current) return;
    setSaving(true);
    try {
      const file = await svgToPngFile(svgRef.current, `trend-${fileSafe(labels.join('-') || 'chart')}.png`);
      openForm({
        machineId,
        versionId,
        type: 'note',
        title: t('online.trend.logTitle', { labels: labels.join(', ') }),
        body: t('online.trend.logBody', { from: formatDateTime(from, locale), to: formatDateTime(to, locale) }),
        links: (samples.data ?? []).map((s) => xrefLink(s.key, s.label, versionId)),
        photos: [file],
      });
    } finally {
      setSaving(false);
    }
  };
  const csv = () => downloadUrl(api.samplesCsvUrl(machineId, q), `trend-${fileSafe(labels.join('-') || 'samples')}.csv`);

  if (defs.isPending) return <Loading />;
  if (defs.isError) return <ErrorBox error={defs.error} onRetry={() => defs.refetch()} />;

  return (
    <div className="trends">
      <section className="panel trend-defs" aria-labelledby="trend-defs-h">
        <h3 id="trend-defs-h" className="h3">
          {t('online.trend.defs')}
        </h3>
        {defs.data.length === 0 ? (
          <p className="muted small">{t('online.trend.none')}</p>
        ) : (
          <ul className="trend-def-list">
            {defs.data.map((d) => (
              <li key={d.id}>
                <label className="check">
                  <input type="checkbox" checked={selected.includes(d.key)} onChange={() => toggleKey(d.key)} />
                  <span className="mono">{d.label}</span>
                </label>
                <span className="small muted">{t('online.samplingIs', { ms: d.samplingMs })}</span>
                <Link className="small" to={xrefHref(machineId, versionId, d.key)}>
                  {t('online.trend.xref')}
                </Link>
                <button type="button" className="btn-icon" onClick={() => window.confirm(t('online.trend.deleteConfirm', { label: d.label })) && del.mutate(d.id)} aria-label={t('online.trend.delete', { label: d.label })}>
                  <Icon name="close" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="small muted">{t('online.trend.howToAdd')}</p>
      </section>

      <div className="row wrap trend-tools">
        <div className="seg" role="group" aria-label={t('online.trend.range')}>
          {RANGES.map((r) => (
            <button key={r.id} type="button" className="seg-btn" aria-pressed={range === r.id} onClick={() => set({ range: r.id === '1h' ? undefined : r.id })}>
              {t(RANGE_LABEL[r.id])}
            </button>
          ))}
        </div>
        <div className="row">
          <button type="button" className="btn btn-small" onClick={() => step(-1)}>
            ← {t('online.trend.earlier')}
          </button>
          <button type="button" className="btn btn-small" onClick={() => step(1)} disabled={live}>
            {t('online.trend.later')} →
          </button>
          <button type="button" className="btn btn-small" onClick={() => (set({ end: undefined }), setAnchor(Date.now()))} aria-pressed={live}>
            {live ? <span className="status-dot live-dot" aria-hidden="true" /> : null} {t('online.trend.now')}
          </button>
        </div>
        <div className="row">
          <button type="button" className="btn btn-small" onClick={csv} disabled={!selected.length}>
            <Icon name="download" /> CSV
          </button>
          <button type="button" className="btn btn-small" onClick={() => void saveToLog()} disabled={!samples.data?.length || saving}>
            <Icon name="book" /> {t('online.trend.toLog')}
          </button>
        </div>
      </div>
      <p className="small muted">
        {formatDateTime(from, locale)} – {live ? t('online.trend.nowLive') : formatDateTime(to, locale)} · {t('online.samplingNote')}{' '}
        {t('online.samplingIs', { ms: config.samplingMs ?? 1000 })}
      </p>
      {selected.length === 0 ? (
        <Empty>{t('online.trend.pick')}</Empty>
      ) : samples.isPending ? (
        <Loading />
      ) : samples.isError ? (
        <ErrorBox error={samples.error} onRetry={() => samples.refetch()} />
      ) : (
        <TrendChart ref={svgRef} series={samples.data} t0={end - rangeMs} t1={end} events={events.data ?? []} locale={locale} title={labels.join(', ')} />
      )}
      {(events.data?.length ?? 0) > 0 && (
        <details className="trend-events">
          <summary>{t('online.trend.alarmsIn', { n: events.data!.filter((e) => e.state === 'raised').length })}</summary>
          <ul className="small">
            {events.data!
              .filter((e) => e.state === 'raised')
              .map((e) => (
                <li key={e.seq}>
                  {formatDateTime(e.sourceTime, locale)} · <span className="mono">{e.id}</span> {e.text}
                </li>
              ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function useRefreshAnchor(live: boolean, ms: number, setAnchor: (n: number) => void) {
  useEffect(() => {
    if (!live) return;
    const id = window.setInterval(() => setAnchor(Date.now()), ms);
    return () => window.clearInterval(id);
  }, [live, ms, setAnchor]);
}

const W = 960;
const LEFT = 150;
const RIGHT = 16;
const TOP = 18;
const NUM_H = 110;
const BOOL_H = 30;
const GAP = 12;
const AXIS_H = 28;

/**
 * The chart as one self-contained SVG (presentation attributes, so it also renders as PNG without
 * the page's CSS). One panel per series on a shared time axis: analog values with a min/max band,
 * booleans as step lanes with pulse ticks; PLC alarms as markers across all panels.
 */
export const TrendChart = function TrendChart({
  ref,
  series,
  t0,
  t1,
  events,
  locale,
  title,
}: {
  ref?: React.Ref<SVGSVGElement>;
  series: SampleSeries[];
  t0: number;
  t1: number;
  events: PlcEvent[];
  locale: string;
  title: string;
}) {
  const { t } = useI18n();
  const x0 = LEFT;
  const x1 = W - RIGHT;
  const panels = series.map((s) => {
    const bool = isBoolSeries(s);
    const pts = downsample(toPoints(s), t0, t1, x1 - x0);
    return { s, bool, pts, h: bool ? BOOL_H : NUM_H };
  });
  let y = TOP;
  const placed = panels.map((p) => {
    const top = y;
    y += p.h + GAP;
    return { ...p, top };
  });
  const height = y + AXIS_H;
  const tk = ticks(t0, t1, 6);
  const fmtTick = (ms: number) => {
    const d = new Date(ms);
    return t1 - t0 > 36 * 3600_000
      ? d.toLocaleDateString(locale, { day: 'numeric', month: 'short' }) + ' ' + d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
      : d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', ...(t1 - t0 <= 15 * 60_000 ? { second: '2-digit' } : {}) });
  };
  const timeFrame: Frame = { t0, t1, x0, x1, yTop: 0, yBottom: 0, vMin: 0, vMax: 1 };
  const raised = events.filter((e) => e.state === 'raised' && Date.parse(e.sourceTime) >= t0 && Date.parse(e.sourceTime) <= t1);
  const fmtNum = (v: number) => (Math.abs(v) >= 1000 ? Math.round(v).toLocaleString(locale) : (Math.round(v * 100) / 100).toLocaleString(locale));

  return (
    <div className="trend-chart-wrap">
      <svg
        ref={ref}
        className="trend-chart"
        xmlns="http://www.w3.org/2000/svg"
        viewBox={`0 0 ${W} ${height}`}
        width="100%"
        role="img"
        aria-label={t('online.trend.chartLabel', { labels: title })}
        fontFamily="system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif"
        fontSize={11}
      >
        <rect x={0} y={0} width={W} height={height} fill="#ffffff" className="tc-bg" />
        {tk.times.map((tm) => (
          <line key={tm} x1={xOf(timeFrame, tm)} x2={xOf(timeFrame, tm)} y1={TOP - 4} y2={height - AXIS_H + 2} stroke="#e2e5ea" className="tc-grid" />
        ))}
        {placed.map((p, i) => {
          const color = COLORS[i % COLORS.length]!;
          const label = p.s.label.length > 22 ? `${p.s.label.slice(0, 21)}…` : p.s.label;
          if (p.bool) {
            const lane = boolLane(p.pts, timeFrame, p.top + 4, p.top + p.h - 4, Math.min(t1, Date.now()));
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
                {lane.fill && <path d={lane.fill} fill={color} fillOpacity={0.22} />}
                {lane.pulses && <path d={lane.pulses} stroke={color} strokeWidth={1.5} />}
                {lane.step && <path d={lane.step} fill="none" stroke={color} strokeWidth={2} />}
                {p.pts.length === 0 && (
                  <text x={(x0 + x1) / 2} y={p.top + p.h / 2 + 4} textAnchor="middle" fill="#535b67" className="tc-muted">
                    {t('online.trend.noData')}
                  </text>
                )}
              </g>
            );
          }
          const [vMin, vMax] = valueExtent(p.pts);
          const f: Frame = { t0, t1, x0, x1, yTop: p.top, yBottom: p.top + p.h, vMin, vMax };
          const paths = seriesPaths(p.pts, f);
          const vt = [vMin + (vMax - vMin) * 0.05, (vMin + vMax) / 2, vMax - (vMax - vMin) * 0.05];
          return (
            <g key={p.s.key}>
              <text x={8} y={p.top + 14} fill="#15191f" className="tc-label">
                {label}
              </text>
              {vt.map((v) => (
                <g key={v}>
                  <line x1={x0} x2={x1} y1={yOf(f, v)} y2={yOf(f, v)} stroke="#eef0f3" className="tc-grid" />
                  <text x={LEFT - 8} y={yOf(f, v) + 3} textAnchor="end" fill="#535b67" fontSize={9} className="tc-muted">
                    {fmtNum(v)}
                  </text>
                </g>
              ))}
              <rect x={x0} y={p.top} width={x1 - x0} height={p.h} fill="none" stroke="#c9ced6" className="tc-frame" />
              {paths.band && <path d={paths.band} fill={color} fillOpacity={0.18} stroke="none" />}
              {paths.line && <path d={paths.line} fill="none" stroke={color} strokeWidth={1.8} strokeLinejoin="round" />}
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
        {tk.times.map((tm) => (
          <text key={tm} x={xOf(timeFrame, tm)} y={height - AXIS_H + 16} textAnchor="middle" fill="#535b67" fontSize={10} className="tc-muted">
            {fmtTick(tm)}
          </text>
        ))}
      </svg>
      <p className="small muted trend-legend">
        <span aria-hidden="true" className="legend-alarm">▼</span> {t('online.trend.legendAlarm')} · {t('online.trend.legendBand')}
      </p>
    </div>
  );
};
