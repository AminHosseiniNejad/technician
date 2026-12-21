import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ArchiveMethod, ArchivePv, SampleSeries } from '@tagzon/api-contract';
import { api } from '../api/client';
import { qk, useArchive, useArchiveData, useNodeMappings } from '../api/hooks';
import { useIsAdmin } from '../auth/AuthContext';
import { useI18n, type MessageKey } from '../i18n';
import { downloadUrl } from '../util/download';
import { formatBytes, formatDateTime } from '../util/format';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';
import { formatLive } from './liveValues';
import { useParamState } from './OnlineTab';
import { fileSafe } from './trendChart';
import { TrendChart } from './TrendsView';
import { xrefHref } from './WatchTablesView';
import './alarmArchive.css';

type Sub = 'browse' | 'pvs';

const RANGES = [
  { id: '1h', ms: 3600_000 },
  { id: '24h', ms: 24 * 3600_000 },
  { id: '7d', ms: 7 * 24 * 3600_000 },
  { id: '30d', ms: 30 * 24 * 3600_000 },
  { id: '1y', ms: 365 * 24 * 3600_000 },
] as const;
type RangeId = (typeof RANGES)[number]['id'];
const PROCESSES = ['optimized_1000', 'raw', 'mean_60', 'mean_3600', 'min_3600', 'max_3600', 'mean_86400'] as const;

const STATE_LABEL: Record<ArchivePv['status']['state'], MessageKey> = {
  archiving: 'archive.state.archiving',
  paused: 'archive.state.paused',
  'not-connected': 'archive.state.not-connected',
  'not-monitored': 'archive.state.not-monitored',
  'not-in-plc': 'archive.state.not-in-plc',
  'never-connected': 'archive.state.never-connected',
};

const days = (n: number, t: (k: MessageKey, v?: Record<string, string | number>) => string) => (n >= 365 && n % 365 === 0 ? t('archive.years', { n: n / 365 }) : t('archive.days', { n }));

/**
 * v0.16 "Archive": values recorded long term by an archive policy (monitor with deadband, or scan with a period;
 * raw retention plus hourly rollups), their status, and a data browser over any time range.
 */
export function ArchiveView({ machineId, versionId }: { machineId: string; versionId: string }) {
  const { t } = useI18n();
  const [params, set] = useParamState();
  const overview = useArchive(machineId);
  const sub: Sub = params.get('sub') === 'pvs' ? 'pvs' : 'browse';

  if (overview.isPending) return <Loading />;
  if (overview.isError) return <ErrorBox error={overview.error} onRetry={() => overview.refetch()} />;
  const o = overview.data;
  return (
    <div className="archive-view">
      <div className="seg" role="group" aria-label={t('archive.views')}>
        <button type="button" className="seg-btn" aria-pressed={sub === 'browse'} onClick={() => set({ sub: undefined })}>
          {t('archive.sub.browse')}
        </button>
        <button type="button" className="seg-btn" aria-pressed={sub === 'pvs'} onClick={() => set({ sub: 'pvs' })}>
          {t('archive.sub.pvs', { n: o.totals.pvs })}
          {o.totals.problems > 0 && <span className="badge alarm-badge alarm-minor alarm-badge-small"> {o.totals.problems}</span>}
        </button>
      </div>
      {sub === 'pvs' ? <PvList machineId={machineId} versionId={versionId} pvs={o.pvs} totals={o.totals} budget={o.budget} /> : <DataBrowser machineId={machineId} pvs={o.pvs} />}
    </div>
  );
}

// ---------------------------------------------------------------- data browser

function DataBrowser({ machineId, pvs }: { machineId: string; pvs: ArchivePv[] }) {
  const { t, locale } = useI18n();
  const [params, set] = useParamState();
  const range = (RANGES.find((r) => r.id === params.get('arange'))?.id ?? '24h') as RangeId;
  // v0.17: a zoomed / panned window has its own span (ms); the range buttons go back to a fixed one
  const spanParam = Number(params.get('aspan'));
  const rangeMs = spanParam >= 1000 && spanParam <= 400 * 86_400_000 ? spanParam : RANGES.find((r) => r.id === range)!.ms;
  const process = PROCESSES.find((p) => p === params.get('process')) ?? 'optimized_1000';
  const endParam = params.get('aend');
  const live = !endParam;
  const [anchor, setAnchor] = useState(() => Date.now());
  const end = live ? anchor : Number(endParam);
  const keys = useMemo(() => (params.get('akeys') ?? '').split(',').filter(Boolean), [params]);
  const selected = keys.length ? keys : pvs.slice(0, 3).map((p) => p.key);
  const q = useMemo(() => ({ keys: selected, from: new Date(end - rangeMs).toISOString(), to: new Date(end).toISOString(), process }), [selected.join(','), end, rangeMs, process]); // eslint-disable-line react-hooks/exhaustive-deps
  const data = useArchiveData(machineId, q, live ? Math.max(10_000, rangeMs / 200) : undefined);
  const svgRef = useRef<SVGSVGElement>(null);
  // The chart's zoom / pan tools: load that window (archived data at full resolution after zooming in).
  const onTimeWindow = (a: number, b: number) => {
    const follow = b >= Date.now() - 1000;
    set({ aspan: String(b - a), aend: follow ? undefined : String(b) });
    if (follow) setAnchor(Date.now());
  };

  const toggle = (k: string) => {
    const next = selected.includes(k) ? selected.filter((x) => x !== k) : [...selected, k].slice(0, 20);
    set({ akeys: next.join(',') || undefined });
  };
  const stepRange = (dir: -1 | 1) => {
    const e = end + dir * rangeMs;
    if (e >= Date.now() - 1000) {
      set({ aend: undefined });
      setAnchor(Date.now());
    } else set({ aend: String(e) });
  };
  const fromRollups = (data.data ?? []).some((s) => s.points.some((p) => p.source === 'rollup'));
  const truncated = (data.data ?? []).some((s) => s.truncated);

  if (!pvs.length) return <Empty>{t('archive.none')}</Empty>;
  return (
    <div className="archive-browser">
      <section className="panel" aria-labelledby="archive-pick-h">
        <h3 id="archive-pick-h" className="h3">
          {t('archive.pick')}
        </h3>
        <ul className="trend-def-list">
          {pvs.map((p) => (
            <li key={p.id}>
              <label className="check">
                <input type="checkbox" checked={selected.includes(p.key)} onChange={() => toggle(p.key)} />
                <span className="mono">{p.label}</span>
              </label>
              <span className={`small archive-state archive-${p.status.state}`}>{t(STATE_LABEL[p.status.state])}</span>
            </li>
          ))}
        </ul>
      </section>
      <div className="row wrap trend-tools">
        <div className="seg" role="group" aria-label={t('archive.range')}>
          {RANGES.map((r) => (
            <button key={r.id} type="button" className="seg-btn" aria-pressed={range === r.id && !params.get('aspan')} onClick={() => set({ arange: r.id === '24h' ? undefined : r.id, aspan: undefined })}>
              {t(`archive.range.${r.id}` as MessageKey)}
            </button>
          ))}
        </div>
        <div className="row">
          <button type="button" className="btn btn-small" onClick={() => stepRange(-1)}>
            ← {t('online.trend.earlier')}
          </button>
          <button type="button" className="btn btn-small" onClick={() => stepRange(1)} disabled={live}>
            {t('online.trend.later')} →
          </button>
          <button type="button" className="btn btn-small" aria-pressed={live} onClick={() => (set({ aend: undefined }), setAnchor(Date.now()))}>
            {t('online.trend.now')}
          </button>
        </div>
        <label className="field-inline">
          <span>{t('archive.process')}</span>
          <select value={process} onChange={(e) => set({ process: e.target.value === 'optimized_1000' ? undefined : e.target.value })}>
            {PROCESSES.map((p) => (
              <option key={p} value={p}>
                {t(`archive.process.${p}` as MessageKey)}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="btn btn-small" disabled={!selected.length} onClick={() => downloadUrl(api.archiveCsvUrl(machineId, q), `archive-${fileSafe(selected.join('-'))}.csv`)}>
          <Icon name="download" /> CSV
        </button>
      </div>
      <p className="small muted">
        {formatDateTime(q.from, locale)} – {live ? t('online.trend.nowLive') : formatDateTime(q.to, locale)}
        {fromRollups ? ` · ${t('archive.fromRollups')}` : ''}
        {truncated ? ` · ${t('archive.truncated')}` : ''}
      </p>
      {selected.length === 0 ? (
        <Empty>{t('archive.pickHint')}</Empty>
      ) : data.isPending ? (
        <Loading />
      ) : data.isError ? (
        <ErrorBox error={data.error} onRetry={() => data.refetch()} />
      ) : (
        <TrendChart ref={svgRef} series={data.data as SampleSeries[]} t0={end - rangeMs} t1={end} events={[]} locale={locale} title={data.data.map((s) => s.label).join(', ')} onTimeWindow={onTimeWindow} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- archived values

function PvList({
  machineId,
  versionId,
  pvs,
  totals,
  budget,
}: {
  machineId: string;
  versionId: string;
  pvs: ArchivePv[];
  totals: { pvs: number; archiving: number; paused: number; problems: number; storedRaw: number; rollupHours: number; approxBytes: number };
  budget?: { maxItems: number; alarmPoints: number; archived: number; samplingMs: number };
}) {
  const { t, locale } = useI18n();
  const isAdmin = useIsAdmin();
  const qc = useQueryClient();
  const [, set] = useParamState();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<ArchivePv | null>(null);
  const [filter, setFilter] = useState('');
  const refresh = () => void qc.invalidateQueries({ queryKey: qk.archive(machineId) });
  const pause = useMutation({ mutationFn: (v: { id: string; paused: boolean }) => api.setArchivePvPaused(machineId, v.id, v.paused), onSuccess: refresh });
  const del = useMutation({ mutationFn: (v: { id: string; deleteData: boolean }) => api.deleteArchivePv(machineId, v.id, v.deleteData), onSuccess: refresh });
  const f = filter.trim().toLowerCase();
  const shown = f ? pvs.filter((p) => `${p.label} ${p.key}`.toLowerCase().includes(f)) : pvs;
  const used = budget ? budget.alarmPoints + budget.archived : 0;

  const remove = (p: ArchivePv) => {
    if (!window.confirm(t('archive.deleteConfirm', { label: p.label }))) return;
    del.mutate({ id: p.id, deleteData: window.confirm(t('archive.deleteDataConfirm', { label: p.label })) });
  };

  return (
    <div className="archive-pvs">
      <p className="small">
        {t('archive.totals', { pvs: totals.pvs, archiving: totals.archiving, paused: totals.paused, problems: totals.problems, rows: totals.storedRaw.toLocaleString(locale), size: formatBytes(totals.approxBytes) })}
      </p>
      {budget && (
        <p className={`small ${used > budget.maxItems ? 'alarm-offline' : 'muted'}`}>
          {used > budget.maxItems && <Icon name="warn" />} {t('archive.budget', { alarms: budget.alarmPoints, archived: budget.archived, max: budget.maxItems, ms: budget.samplingMs })}
        </p>
      )}
      <div className="row wrap">
        <label className="field-inline">
          <span className="visually-hidden">{t('alarmtree.filter')}</span>
          <input type="search" placeholder={t('alarmtree.filter')} value={filter} onChange={(e) => setFilter(e.target.value)} />
        </label>
        {isAdmin && (
          <button type="button" className="btn btn-primary btn-small" onClick={() => setAdding(true)}>
            <Icon name="plus" /> {t('archive.add')}
          </button>
        )}
      </div>
      {(pause.error ?? del.error) && <ErrorBox error={pause.error ?? del.error} />}
      {shown.length === 0 ? (
        <Empty>{t('archive.none')}</Empty>
      ) : (
        <div className="table-wrap">
          <table className="table archive-table">
            <thead>
              <tr>
                <th>{t('archive.col.value')}</th>
                <th>{t('archive.col.policy')}</th>
                <th>{t('archive.col.state')}</th>
                <th>{t('archive.col.last')}</th>
                <th>{t('archive.col.stored')}</th>
                <th>{t('archive.col.retention')}</th>
                <th>
                  <span className="visually-hidden">{t('archive.col.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((p) => (
                <tr key={p.id}>
                  <td>
                    <Link className="mono" to={xrefHref(machineId, versionId, p.key)}>
                      {p.label}
                    </Link>
                    {p.datatype && <div className="small muted">{p.datatype}</div>}
                  </td>
                  <td className="small">{p.method === 'scan' ? t('archive.scanEvery', { s: p.periodMs / 1000 }) : p.deadband > 0 ? t('archive.monitorDeadband', { d: p.deadband }) : t('archive.monitor')}</td>
                  <td>
                    <span className={`small archive-state archive-${p.status.state}`}>{t(STATE_LABEL[p.status.state])}</span>
                  </td>
                  <td>
                    <span className="mono">{p.status.lastValue === undefined ? '–' : formatLive(p.status.lastValue)}</span>
                    {p.status.lastQuality && !p.status.lastQuality.startsWith('Good') && <span className="small sev-error"> {p.status.lastQuality}</span>}
                    <div className="small muted">{p.status.lastStoredAt ? formatDateTime(p.status.lastStoredAt, locale) : ''}</div>
                  </td>
                  <td className="small">
                    {t('archive.storedCounts', { raw: p.status.storedRaw.toLocaleString(locale), day: p.status.stored24h.toLocaleString(locale), hours: p.status.rollupHours.toLocaleString(locale) })}
                  </td>
                  <td className="small">
                    {t('archive.retention', { raw: days(p.rawDays, t), rollup: p.rollupDays ? days(p.rollupDays, t) : t('archive.noRollups') })}
                  </td>
                  <td>
                    <div className="row wrap">
                      <button type="button" className="btn btn-small" onClick={() => set({ sub: undefined, akeys: p.key })}>
                        {t('archive.show')}
                      </button>
                      {isAdmin && (
                        <>
                          <button type="button" className="btn btn-small" disabled={pause.isPending} onClick={() => pause.mutate({ id: p.id, paused: !p.paused })}>
                            {p.paused ? t('archive.resume') : t('archive.pause')}
                          </button>
                          <button type="button" className="btn btn-small" onClick={() => setEditing(p)}>
                            {t('alarmtree.edit')}
                          </button>
                          <button type="button" className="btn-icon" aria-label={t('archive.delete', { label: p.label })} onClick={() => remove(p)}>
                            <Icon name="close" />
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="small muted">{t('archive.help')}</p>
      {(adding || editing) && (
        <PolicyForm
          machineId={machineId}
          editing={editing}
          samplingMs={budget?.samplingMs ?? 1000}
          archived={new Set(pvs.map((p) => p.key))}
          onClose={() => (setAdding(false), setEditing(null))}
          onSaved={() => (setAdding(false), setEditing(null), refresh())}
        />
      )}
    </div>
  );
}

function PolicyForm({
  machineId,
  editing,
  samplingMs,
  archived,
  onClose,
  onSaved,
}: {
  machineId: string;
  editing: ArchivePv | null;
  samplingMs: number;
  archived: Set<string>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const mappings = useNodeMappings(machineId, !editing);
  const [keys, setKeys] = useState<string[]>([]);
  const [keyInput, setKeyInput] = useState('');
  const [method, setMethod] = useState<ArchiveMethod>(editing?.method ?? 'monitor');
  const [periodS, setPeriodS] = useState(String((editing?.periodMs ?? Math.max(10_000, samplingMs)) / 1000));
  const [deadband, setDeadband] = useState(String(editing?.deadband ?? 0));
  const [rawDays, setRawDays] = useState(String(editing?.rawDays ?? 365));
  const [rollupDays, setRollupDays] = useState(String(editing?.rollupDays ?? 3650));
  const [result, setResult] = useState<string | null>(null);
  const pickable = (mappings.data ?? []).filter((m) => m.online !== false && !archived.has(m.key));

  const addKey = (raw: string) => {
    const parts = raw
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!parts.length) return;
    setKeys((k) => [...new Set([...k, ...parts])]);
    setKeyInput('');
  };

  const save = useMutation({
    mutationFn: async () => {
      const policy = { method, periodMs: Math.round(Number(periodS) * 1000), deadband: Number(deadband) || 0, rawDays: Number(rawDays), rollupDays: Number(rollupDays) };
      if (editing) {
        await api.updateArchivePv(machineId, editing.id, policy);
        return null;
      }
      const all = keyInput.trim() ? [...new Set([...keys, keyInput.trim()])] : keys;
      return api.addArchivePvs(machineId, { keys: all, ...policy });
    },
    onSuccess: (r) => {
      if (r && r.skipped.length) {
        setResult(t('archive.addResult', { added: r.added.length, skipped: r.skipped.map((s) => `${s.key} (${t(`archive.skip.${s.reason}` as MessageKey)})`).join(', ') }));
        setKeys([]);
        return;
      }
      onSaved();
    },
  });

  return (
    <div className="aa-backdrop" role="presentation" onClick={onClose}>
      <form
        className="card aa-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={editing ? t('archive.editTitle', { label: editing.label }) : t('archive.add')}
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <h3 className="h3">{editing ? t('archive.editTitle', { label: editing.label }) : t('archive.add')}</h3>
        {!editing && (
          <div className="field">
            <label htmlFor="archive-key">{t('archive.form.values')}</label>
            <div className="row">
              <input
                id="archive-key"
                className="mono"
                list="archive-pv-list"
                value={keyInput}
                placeholder="tag:Level_Raw"
                onChange={(e) => setKeyInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addKey(keyInput);
                  }
                }}
              />
              <button type="button" className="btn btn-small" onClick={() => addKey(keyInput)}>
                <Icon name="plus" /> {t('archive.form.addKey')}
              </button>
            </div>
            <datalist id="archive-pv-list">
              {pickable.slice(0, 3000).map((m) => (
                <option key={m.key} value={m.key}>
                  {m.label} ({m.datatype})
                </option>
              ))}
            </datalist>
            {keys.length > 0 && (
              <ul className="archive-chips">
                {keys.map((k) => (
                  <li key={k} className="badge">
                    <span className="mono">{k}</span>
                    <button type="button" className="btn-icon" aria-label={t('archive.form.removeKey', { key: k })} onClick={() => setKeys(keys.filter((x) => x !== k))}>
                      <Icon name="close" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <span className="small muted">{t('archive.form.valuesHelp')}</span>
          </div>
        )}
        <fieldset className="field">
          <legend>{t('archive.form.method')}</legend>
          <label className="check">
            <input type="radio" name="method" checked={method === 'monitor'} onChange={() => setMethod('monitor')} /> {t('archive.form.monitor')}
          </label>
          <label className="check">
            <input type="radio" name="method" checked={method === 'scan'} onChange={() => setMethod('scan')} /> {t('archive.form.scan')}
          </label>
        </fieldset>
        <div className="row wrap">
          {method === 'scan' ? (
            <label className="field-inline">
              <span>{t('archive.form.period')}</span>
              <input type="number" min={Math.max(0.1, samplingMs / 1000)} max={86400} step="any" value={periodS} onChange={(e) => setPeriodS(e.target.value)} />
            </label>
          ) : (
            <label className="field-inline">
              <span>{t('archive.form.deadband')}</span>
              <input type="number" min={0} step="any" value={deadband} onChange={(e) => setDeadband(e.target.value)} />
            </label>
          )}
          <label className="field-inline">
            <span>{t('archive.form.rawDays')}</span>
            <input type="number" min={1} max={3650} value={rawDays} onChange={(e) => setRawDays(e.target.value)} />
          </label>
          <label className="field-inline">
            <span>{t('archive.form.rollupDays')}</span>
            <input type="number" min={0} max={3650} value={rollupDays} onChange={(e) => setRollupDays(e.target.value)} />
          </label>
        </div>
        <p className="small muted">{t('archive.form.help')}</p>
        {result && (
          <p className="small" role="status">
            {result}
          </p>
        )}
        {save.isError && <ErrorBox error={save.error} />}
        <div className="row wrap">
          <button type="submit" className="btn btn-primary" disabled={save.isPending || (!editing && !keys.length && !keyInput.trim())}>
            {t('alarmtree.form.save')}
          </button>
          <button type="button" className="btn" onClick={result ? onSaved : onClose}>
            {result ? t('app.close') : t('app.cancel')}
          </button>
        </div>
      </form>
    </div>
  );
}
