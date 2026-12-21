import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { OnlineConfig } from '@tagzon/api-contract';
import { api } from '../api/client';
import { qk, usePlcEvents, useSamples, useTrends } from '../api/hooks';
import { useI18n, type MessageKey } from '../i18n';
import { useOpenEntryForm } from '../logbook/EntryForm';
import { xrefLink } from '../logbook/links';
import { downloadUrl } from '../util/download';
import { formatDateTime } from '../util/format';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';
import { useParamState } from './OnlineTab';
import { TrendChart } from './PlotChart';
import { appendLive, fileSafe, MAX_SPAN_MS, MIN_SPAN_MS, num, RANGES, type Pt, type RangeId } from './trendChart';
import { onlineReady, useLiveValues } from './useLive';
import { isGood } from './liveValues';
import { svgToPngFile } from './svgPng';
import { xrefHref } from './WatchTablesView';

const RANGE_LABEL: Record<RangeId, MessageKey> = { '10m': 'online.range.10m', '1h': 'online.range.1h', '24h': 'online.range.24h', '7d': 'online.range.7d' };
/** Reload interval for a window of this length (zoomed windows included). */
const refreshFor = (ms: number) => (ms <= 15 * 60_000 ? 5_000 : ms <= 2 * 3600_000 ? 10_000 : ms <= 2 * 86_400_000 ? 60_000 : 300_000);

/** "Trender": recorded samples of chosen keys as plain SVG, with PLC alarm markers. */
export function TrendsView({ machineId, versionId, config }: { machineId: string; versionId: string; config: OnlineConfig }) {
  const { t, locale } = useI18n();
  const defs = useTrends(machineId);
  const qc = useQueryClient();
  const [params, set] = useParamState();
  const range = (RANGES.find((r) => r.id === params.get('range'))?.id ?? '1h') as RangeId;
  // v0.17: a zoomed / panned window has its own span (ms); the range buttons go back to a fixed one
  const spanParam = Number(params.get('span'));
  const rangeMs = spanParam >= MIN_SPAN_MS && spanParam <= MAX_SPAN_MS ? spanParam : RANGES.find((r) => r.id === range)!.ms;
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
  const samples = useSamples(machineId, q, { refetchMs: live ? refreshFor(rangeMs) : undefined });
  // v0.17 real time: in "Now" mode with the gateway connected, live values are added to the chart as they arrive
  // and the window moves every second; the recorded samples are reloaded as before to fill in.
  const streaming = live && onlineReady(config);
  const liveState = useLiveValues(machineId, selected, streaming);
  const tails = useLiveTails(liveState.values, selected, streaming, rangeMs);
  const events = usePlcEvents(machineId, { kind: 'alarm', from, to, limit: 500 }, live ? refreshFor(rangeMs) : undefined);
  // Move the live window forward on every refresh tick.
  useRefreshAnchor(live, refreshFor(rangeMs), setAnchor);
  // The chart's zoom / pan tools: load that window. Ending at (about) now keeps following the PLC.
  const onTimeWindow = (a: number, b: number) => {
    const follow = b >= Date.now() - 1000;
    set({ span: String(b - a), end: follow ? undefined : String(b) });
    if (follow) setAnchor(Date.now());
  };
  // While streaming, only the drawn window moves every second (the recorded samples reload at their own pace).
  const [tick, setTick] = useState(() => Date.now());
  useRefreshAnchor(streaming, 1000, setTick);
  const shownEnd = streaming ? Math.max(end, tick) : end;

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
            <button key={r.id} type="button" className="seg-btn" aria-pressed={range === r.id && !params.get('span')} onClick={() => set({ range: r.id === '1h' ? undefined : r.id, span: undefined })}>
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
        <TrendChart ref={svgRef} series={samples.data} tails={tails} t0={shownEnd - rangeMs} t1={shownEnd} events={events.data ?? []} locale={locale} title={labels.join(', ')} onTimeWindow={onTimeWindow} />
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

/** Live points per key, collected while streaming (one per new value, at its PLC time; bad quality as a gap). */
function useLiveTails(values: Map<string, { value: unknown; quality: string; sourceTime?: string; receivedAt: number; ageMs: number }>, keys: string[], on: boolean, keepMs: number) {
  const [tails, setTails] = useState<Map<string, Pt[]>>(() => new Map());
  const sig = keys.join(',');
  useEffect(() => {
    if (!on) setTails(new Map());
  }, [on, sig]);
  useEffect(() => {
    if (!on) return;
    setTails((prev) => {
      const now = Date.now();
      const next = new Map<string, Pt[]>();
      for (const k of keys) {
        const cell = values.get(k);
        const tail = prev.get(k) ?? [];
        if (!cell) {
          next.set(k, tail);
          continue;
        }
        const src = cell.sourceTime ? Date.parse(cell.sourceTime) : NaN;
        // PLC time when known, never later than arrival (a PLC clock ahead of this one would put it past "now")
        const t = Math.min(Number.isFinite(src) ? src : cell.receivedAt - cell.ageMs, cell.receivedAt);
        const v = isGood(cell.quality) ? num(cell.value as number | boolean | string | null) : null;
        next.set(k, appendLive(tail, { t, v }, now, keepMs));
      }
      return next;
    });
  }, [values, on, sig, keepMs]); // eslint-disable-line react-hooks/exhaustive-deps
  return tails;
}

function useRefreshAnchor(live: boolean, ms: number, setAnchor: (n: number) => void) {
  useEffect(() => {
    if (!live) return;
    const id = window.setInterval(() => setAnchor(Date.now()), ms);
    return () => window.clearInterval(id);
  }, [live, ms, setAnchor]);
}


// v0.17: the chart with its data-browser tools lives in PlotChart.tsx (archive and alarm capture use it too).
export { TrendChart };
