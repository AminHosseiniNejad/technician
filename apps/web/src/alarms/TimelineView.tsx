import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import type { AlarmCategory, AlarmDataset, AlarmOccurrence } from '@technician/api-contract';
import { api, type OccurrenceQuery } from '../api/client';
import { qk, useAlarmKpis, useEpisodes, useOccurrences } from '../api/hooks';
import { useI18n } from '../i18n';
import { formatDateTime } from '../util/format';
import { ErrorBox, Icon, Loading } from '../util/Status';
import { CATEGORIES, formatDuration, isNominal } from './alarmUtil';
import { CategoryBadge, CategoryLegend, catHelp, catName, stateName } from './CategoryUi';
import { clip, layoutTimeline, ticks, timeScale } from './timeline';

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const LIMIT = 2000;
const LABEL_W = 190;

/** <input type="datetime-local"> value in local time. */
function toLocal(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function TimelineView({ dataset }: { dataset: AlarmDataset }) {
  const { t, locale } = useI18n();
  const [params, setParams] = useSearchParams();
  const kpis = useAlarmKpis(dataset.id);
  const alarmFilter = params.get('alarm') ?? undefined;
  const at = params.get('at');
  const dataFrom = kpis.data ? new Date(kpis.data.from).getTime() : undefined;
  const dataTo = kpis.data ? new Date(kpis.data.to).getTime() : undefined;

  const [range, setRange] = useState<{ from: number; to: number } | null>(null);
  useEffect(() => {
    if (range || dataTo === undefined || dataFrom === undefined) return;
    if (at) {
      const a = new Date(at).getTime();
      setRange({ from: a - 2 * HOUR, to: a + HOUR });
    } else setRange({ from: Math.max(dataFrom, dataTo - 2 * DAY), to: dataTo });
  }, [dataFrom, dataTo, at, range]);

  const [hideNominal, setHideNominal] = useState(true);
  const [cats, setCats] = useState<AlarmCategory[]>([]);
  const [selected, setSelected] = useState<AlarmOccurrence | null>(null);

  const base: OccurrenceQuery = {
    from: range ? new Date(range.from).toISOString() : undefined,
    to: range ? new Date(range.to).toISOString() : undefined,
    category: cats.length ? cats : undefined,
    alarmId: alarmFilter,
  };
  const occ = useOccurrences(dataset.id, { ...base, hideNominal, limit: LIMIT }, !!range);
  // Same filter without "hide nominal", only for the count of folded rows.
  const all = useOccurrences(dataset.id, { ...base, limit: 1 }, !!range && hideNominal);
  const hidden = hideNominal && all.data && occ.data ? Math.max(0, all.data.total - occ.data.total) : 0;

  if (kpis.isPending || !range) return kpis.isError ? <ErrorBox error={kpis.error} /> : <Loading />;
  const full = { from: dataFrom!, to: dataTo! };
  const preset = (span: number | null) => {
    setSelected(null);
    setRange(span === null ? full : { from: Math.max(full.from, range.to - span), to: range.to });
  };
  const zoom = (factor: number) => {
    const mid = (range.from + range.to) / 2;
    const half = Math.max(5 * 60_000, ((range.to - range.from) * factor) / 2);
    setRange({ from: Math.max(full.from, mid - half), to: Math.min(full.to, mid + half) });
  };
  const toggleCat = (c: AlarmCategory) => setCats(cats.includes(c) ? cats.filter((x) => x !== c) : [...cats, c]);
  const clearAlarm = () => {
    const next = new URLSearchParams(params);
    next.delete('alarm');
    next.delete('at');
    setParams(next, { replace: true });
  };

  return (
    <div className="timeline-view">
      <div className="filters tl-controls">
        <label className="field field-inline">
          <span>{t('tl.from')}</span>
          <input
            type="datetime-local"
            value={toLocal(range.from)}
            onChange={(e) => {
              const v = new Date(e.target.value).getTime();
              if (Number.isFinite(v) && v < range.to) setRange({ ...range, from: v });
            }}
          />
        </label>
        <label className="field field-inline">
          <span>{t('tl.to')}</span>
          <input
            type="datetime-local"
            value={toLocal(range.to)}
            onChange={(e) => {
              const v = new Date(e.target.value).getTime();
              if (Number.isFinite(v) && v > range.from) setRange({ ...range, to: v });
            }}
          />
        </label>
        <div className="seg" role="group" aria-label={t('tl.zoom')}>
          <button type="button" className="seg-btn" onClick={() => preset(6 * HOUR)}>
            {t('tl.6h')}
          </button>
          <button type="button" className="seg-btn" onClick={() => preset(DAY)}>
            {t('tl.day')}
          </button>
          <button type="button" className="seg-btn" onClick={() => preset(7 * DAY)}>
            {t('tl.week')}
          </button>
          <button type="button" className="seg-btn" onClick={() => preset(null)}>
            {t('tl.all')}
          </button>
          <button type="button" className="seg-btn" onClick={() => zoom(0.5)} aria-label={t('tl.zoomIn')}>
            <Icon name="plus" />
          </button>
          <button type="button" className="seg-btn" onClick={() => zoom(2)} aria-label={t('tl.zoomOut')}>
            <Icon name="minus" />
          </button>
        </div>
      </div>

      <div className="filters tl-filters">
        <label className="check tl-hide">
          <input type="checkbox" checked={hideNominal} onChange={(e) => setHideNominal(e.target.checked)} />
          <span>{t('tl.hideNominal')}</span>
        </label>
        <div className="chip-row" role="group" aria-label={t('tl.categories')}>
          {CATEGORIES.map((c) => {
            const off = hideNominal && isNominal(c);
            return (
              <button
                key={c}
                type="button"
                className={`chip cat-chip cat-${c}`}
                aria-pressed={cats.includes(c)}
                disabled={off}
                title={`${c} ${t(catName(c))}: ${t(catHelp(c))}${off ? ` (${t('tl.hiddenByToggle')})` : ''}`}
                onClick={() => toggleCat(c)}
              >
                <strong>{c}</strong> {t(catName(c))}
              </button>
            );
          })}
          {cats.length > 0 && (
            <button type="button" className="chip" onClick={() => setCats([])}>
              <Icon name="cross" /> {t('tl.clearCats')}
            </button>
          )}
        </div>
      </div>
      {hideNominal && hidden > 0 && (
        <p className="notice notice-info small tl-hidden">
          <Icon name="help" /> {t('tl.hiddenCount', { n: hidden })}
        </p>
      )}
      {alarmFilter && (
        <p className="row wrap small">
          <span>{t('tl.onlyAlarm', { id: alarmFilter })}</span>
          <button type="button" className="btn btn-small" onClick={clearAlarm}>
            <Icon name="cross" /> {t('tl.showAll')}
          </button>
        </p>
      )}
      <CategoryLegend />

      {occ.isPending ? (
        <Loading />
      ) : occ.isError ? (
        <ErrorBox error={occ.error} onRetry={() => occ.refetch()} />
      ) : (
        <>
          <p className="small muted">
            {t('tl.showing', { n: occ.data.items.length, total: occ.data.total })}
            {occ.data.total > occ.data.items.length && ` · ${t('tl.zoomForMore')}`}
          </p>
          <TimelineSvg
            items={occ.data.items}
            states={occ.data.states}
            from={range.from}
            to={range.to}
            selectedId={selected?.id}
            onSelect={setSelected}
            onRange={(from, to) => setRange({ from, to })}
          />
        </>
      )}
      {selected && <OccurrenceDetails occ={selected} items={occ.data?.items ?? []} dataset={dataset} onSelect={setSelected} onClose={() => setSelected(null)} locale={locale} />}
    </div>
  );
}

function TimelineSvg({
  items,
  states,
  from,
  to,
  selectedId,
  onSelect,
  onRange,
}: {
  items: AlarmOccurrence[];
  states: { start: string; end: string; state: import('@technician/api-contract').MachineState }[];
  from: number;
  to: number;
  selectedId?: string;
  onSelect: (o: AlarmOccurrence) => void;
  onRange: (from: number, to: number) => void;
}) {
  const { t, locale } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => e && setWidth(Math.max(480, Math.floor(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const scale = useMemo(() => timeScale(from, to, LABEL_W, width - 12), [from, to, width]);
  const layout = useMemo(() => layoutTimeline(items, states, scale, { top: 22, laneHeight: 30, rowHeight: 26 }), [items, states, scale]);
  const tk = useMemo(() => ticks(from, to, Math.max(3, Math.floor((width - LABEL_W) / 110))), [from, to, width]);
  const fmtTick = (ms: number) =>
    new Date(ms).toLocaleString(locale === 'sv' ? 'sv-SE' : 'en-GB', tk.step >= DAY ? { day: 'numeric', month: 'short' } : { hour: '2-digit', minute: '2-digit', ...(tk.step >= 6 * HOUR ? { day: 'numeric', month: 'short' } : {}) });
  const onKey = (e: KeyboardEvent, o: AlarmOccurrence) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelect(o);
    }
  };
  const laneY = 22;

  return (
    <div className="tl-wrap" ref={ref}>
      <svg className="tl-svg" width={width} height={layout.height} viewBox={`0 0 ${width} ${layout.height}`} role="group" aria-label={t('tl.svgLabel')}>
        {tk.times.map((ms) => (
          <g key={ms} className="tl-tick">
            <line x1={scale.x(ms)} x2={scale.x(ms)} y1={16} y2={layout.height} />
            <text x={scale.x(ms) + 3} y={12}>
              {fmtTick(ms)}
            </text>
          </g>
        ))}
        <text x={4} y={laneY + 19} className="tl-rowlabel">
          {t('tl.stateLane')}
        </text>
        {layout.bands.map((b, i) => (
          <g key={i} className={`tl-band state-${b.state}`} onClick={() => onRange(new Date(b.start).getTime(), new Date(b.end).getTime())}>
            <rect x={b.x} y={laneY} width={b.w} height={30} />
            {b.w > 44 && (
              <text x={b.x + 4} y={laneY + 19} className="tl-bandtext">
                {clip(t(stateName(b.state)), Math.floor(b.w / 7))}
              </text>
            )}
            <title>{`${t(stateName(b.state))}: ${formatDateTime(b.start, locale)} – ${formatDateTime(b.end, locale)}`}</title>
          </g>
        ))}
        {layout.rows.map((r) => (
          <g key={r.alarmId} className="tl-row">
            <line x1={0} x2={width} y1={r.y + 25} y2={r.y + 25} className="tl-rowline" />
            <text x={4} y={r.y + 17} className="tl-rowlabel">
              <title>{`${r.alarmId} ${r.text}`}</title>
              {clip(r.text, 26)}
            </text>
            {r.bars.map((b) => (
              <g
                key={b.occ.id}
                className={`tl-bar cat-${b.occ.category}${b.occ.id === selectedId ? ' is-selected' : ''}${b.open ? ' is-open' : ''}`}
                role="button"
                tabIndex={0}
                aria-label={`${b.occ.text}, ${b.occ.category} ${t(catName(b.occ.category))}, ${formatDateTime(b.occ.raisedAt, locale)}`}
                onClick={() => onSelect(b.occ)}
                onKeyDown={(e) => onKey(e, b.occ)}
              >
                <rect x={b.x} y={r.y + 4} width={b.w} height={18} rx={2} />
                {b.w >= 22 && (
                  <text x={b.x + 3} y={r.y + 17} className="tl-bartext">
                    {b.occ.category}
                  </text>
                )}
                <title>{`${b.occ.category} · ${b.occ.text} · ${formatDateTime(b.occ.raisedAt, locale)}${b.occ.durationMs !== undefined ? ` · ${formatDuration(b.occ.durationMs)}` : ''}`}</title>
              </g>
            ))}
          </g>
        ))}
        {layout.rows.length === 0 && (
          <text x={LABEL_W} y={layout.rowsTop + 18} className="tl-rowlabel">
            {t('tl.empty')}
          </text>
        )}
      </svg>
    </div>
  );
}

function OccurrenceDetails({
  occ,
  items,
  dataset,
  onSelect,
  onClose,
  locale,
}: {
  occ: AlarmOccurrence;
  items: AlarmOccurrence[];
  dataset: AlarmDataset;
  onSelect: (o: AlarmOccurrence) => void;
  onClose: () => void;
  locale: string;
}) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const episodes = useEpisodes(dataset.id);
  const episode = episodes.data?.find((e) => e.id === occ.episodeId);
  const parent = occ.parentId ? items.find((o) => o.id === occ.parentId) : undefined;
  const [cat, setCat] = useState<AlarmCategory>(occ.label?.category ?? occ.category);
  const [cause, setCause] = useState(occ.label?.cause ?? '');
  useEffect(() => {
    setCat(occ.label?.category ?? occ.category);
    setCause(occ.label?.cause ?? '');
  }, [occ]);
  const save = useMutation({
    mutationFn: () => api.labelOccurrence(dataset.id, occ.id, { category: cat, cause: cause.trim() || undefined }),
    onSuccess: (o) => {
      onSelect(o);
      void qc.invalidateQueries({ queryKey: qk.alarmDataset(dataset.id) });
    },
  });

  return (
    <section className="panel occ-details" aria-labelledby="occ-title">
      <div className="row wrap occ-head">
        <h3 id="occ-title">
          <CategoryBadge category={occ.category} withName /> {occ.text}
        </h3>
        <button type="button" className="btn-icon" onClick={onClose} aria-label={t('app.close')}>
          <Icon name="close" />
        </button>
      </div>
      <dl className="kv">
        <dt>{t('occ.alarmId')}</dt>
        <dd className="mono">
          {occ.alarmId}
          {occ.alarmClass ? ` · ${occ.alarmClass}` : ''}
        </dd>
        <dt>{t('occ.raised')}</dt>
        <dd>{formatDateTime(occ.raisedAt, locale)}</dd>
        <dt>{t('occ.cleared')}</dt>
        <dd>{occ.clearedAt ? `${formatDateTime(occ.clearedAt, locale)} (${formatDuration(occ.durationMs)})` : t('occ.stillActive')}</dd>
        {occ.ackedAt && (
          <>
            <dt>{t('occ.acked')}</dt>
            <dd>{formatDateTime(occ.ackedAt, locale)}</dd>
          </>
        )}
        <dt>{t('occ.state')}</dt>
        <dd>{t(stateName(occ.state))}</dd>
        <dt>{t('occ.category')}</dt>
        <dd>
          <span>
            {t(catHelp(occ.category))}
            <br />
            <span className="small muted">{occ.reason}</span>
          </span>
        </dd>
        {occ.parentId && (
          <>
            <dt>{t('occ.parent')}</dt>
            <dd>
              {parent ? (
                <button type="button" className="btn btn-small" onClick={() => onSelect(parent)}>
                  {parent.text} ({formatDateTime(parent.raisedAt, locale)})
                </button>
              ) : (
                <span className="mono">{occ.parentId}</span>
              )}
            </dd>
          </>
        )}
        {occ.episodeId && (
          <>
            <dt>{t('occ.episode')}</dt>
            <dd>
              {episode
                ? t(episode.kind === 'flood' ? 'occ.episodeFlood' : 'occ.episodeStop', {
                    n: episode.count,
                    from: formatDateTime(episode.start, locale),
                    first: episode.firstOutId === occ.id ? t('occ.isFirstOut') : '',
                  })
                : occ.episodeId}
              {episode?.tieBrokenByCode && <span className="small muted"> · {t('occ.tieByCode')}</span>}
            </dd>
          </>
        )}
        {occ.timeFlag && (
          <>
            <dt>{t('occ.timeFlag')}</dt>
            <dd>
              <span className="badge badge-warn">
                <Icon name="warn" /> {t(occ.timeFlag === 'dst-ambiguous' ? 'occ.dst' : 'occ.outOfOrder')}
              </span>
            </dd>
          </>
        )}
        {occ.label && (
          <>
            <dt>{t('occ.label')}</dt>
            <dd>
              {occ.label.category}
              {occ.label.cause ? `: ${occ.label.cause}` : ''} · {occ.label.byName}, {formatDateTime(occ.label.at, locale)}
            </dd>
          </>
        )}
      </dl>
      <form
        className="row wrap occ-relabel"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <label className="field field-inline">
          <span>{t('occ.relabel')}</span>
          <select value={cat} onChange={(e) => setCat(e.target.value as AlarmCategory)}>
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c} {t(catName(c))}
              </option>
            ))}
          </select>
        </label>
        <label className="field field-inline">
          <span>{t('occ.cause')}</span>
          <input value={cause} onChange={(e) => setCause(e.target.value)} placeholder={t('occ.causePh')} />
        </label>
        <button type="submit" className="btn" disabled={save.isPending}>
          <Icon name="check" /> {t('app.save')}
        </button>
        {save.isError && <ErrorBox error={save.error} />}
      </form>
    </section>
  );
}
