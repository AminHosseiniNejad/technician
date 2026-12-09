import { useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { OnlineConfig, WatchTable } from '@technician/api-contract';
import { api, isApiError } from '../api/client';
import { qk, useSearch, useWatchTables } from '../api/hooks';
import { useI18n, type MessageKey } from '../i18n';
import { formatDateTime } from '../util/format';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';
import { useDebounced } from '../util/useDebounced';
import { cellAge, type LiveFormat } from './liveValues';
import { LiveValueView } from './LiveContext';
import { useParamState } from './OnlineTab';
import { onlineReady, staleIn, useLiveValues } from './useLive';
import { parseWatchTableXml, type WatchXmlPreview } from './watchXml';

type Row = WatchTable['keys'][number];
const FORMATS: { id: LiveFormat; label: MessageKey }[] = [
  { id: 'auto', label: 'online.fmt.auto' },
  { id: 'bool', label: 'online.fmt.bool' },
  { id: 'dec', label: 'online.fmt.dec' },
  { id: 'hex', label: 'online.fmt.hex' },
  { id: 'bin', label: 'online.fmt.bin' },
  { id: 'real', label: 'online.fmt.real' },
];

export const xrefHref = (machineId: string, versionId: string, key: string) =>
  `/machines/${encodeURIComponent(machineId)}/versions/${encodeURIComponent(versionId)}/blocks?xref=${encodeURIComponent(key)}`;

/** "Bevakningstabeller": named key lists with live values. Watching only; there is no modify column. */
export function WatchTablesView({ machineId, versionId, config }: { machineId: string; versionId: string; config: OnlineConfig }) {
  const { t, locale } = useI18n();
  const list = useWatchTables(machineId);
  const [params, set] = useParamState();
  const [mode, setMode] = useState<'run' | 'edit' | 'new' | 'import'>('run');
  const tableId = params.get('table') ?? list.data?.[0]?.id;
  const table = list.data?.find((w) => w.id === tableId);

  if (list.isPending) return <Loading />;
  if (list.isError) return <ErrorBox error={list.error} onRetry={() => list.refetch()} />;

  return (
    <div className="watch-layout">
      <aside className="watch-side" aria-label={t('online.view.watch')}>
        <div className="row wrap">
          <button type="button" className="btn btn-small" onClick={() => setMode('new')}>
            <Icon name="plus" /> {t('online.watch.new')}
          </button>
          <button type="button" className="btn btn-small" onClick={() => setMode('import')}>
            <Icon name="upload" /> {t('online.watch.import')}
          </button>
        </div>
        {list.data.length === 0 ? (
          <Empty>{t('online.watch.none')}</Empty>
        ) : (
          <ul className="menu-list watch-list">
            {list.data.map((w) => (
              <li key={w.id}>
                <button
                  type="button"
                  className={`menu-item${w.id === tableId && mode !== 'new' && mode !== 'import' ? ' is-active' : ''}`}
                  aria-current={w.id === tableId ? 'true' : undefined}
                  onClick={() => {
                    set({ table: w.id });
                    setMode('run');
                  }}
                >
                  <span>{w.name}</span>
                  <span className="small muted">{t('online.watch.rows', { n: w.keys.length })}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </aside>
      <section className="watch-main">
        {mode === 'new' ? (
          <WatchEditor
            machineId={machineId}
            versionId={versionId}
            onDone={(w) => {
              setMode('run');
              if (w) set({ table: w.id });
            }}
          />
        ) : mode === 'import' ? (
          <WatchImport
            machineId={machineId}
            onDone={(w) => {
              setMode('run');
              if (w) set({ table: w.id });
            }}
          />
        ) : !table ? (
          <Empty>{t('online.watch.pick')}</Empty>
        ) : mode === 'edit' ? (
          <WatchEditor key={table.id} machineId={machineId} versionId={versionId} table={table} onDone={() => setMode('run')} />
        ) : (
          <WatchRun key={table.id} machineId={machineId} versionId={versionId} config={config} table={table} onEdit={() => setMode('edit')} updated={formatDateTime(table.updatedAt, locale)} />
        )}
      </section>
    </div>
  );
}

function WatchRun({ machineId, versionId, config, table, onEdit, updated }: { machineId: string; versionId: string; config: OnlineConfig; table: WatchTable; onEdit: () => void; updated: string }) {
  const { t } = useI18n();
  const ready = onlineReady(config);
  const keys = useMemo(() => table.keys.map((k) => k.key), [table.keys]);
  const live = useLiveValues(machineId, keys, ready);
  const sampling = config.samplingMs ?? 1000;
  const navigate = useNavigate();
  const trendAll = () => navigate(`/machines/${encodeURIComponent(machineId)}/versions/${encodeURIComponent(versionId)}/online?view=trends&keys=${table.keys.slice(0, 6).map((k) => encodeURIComponent(k.key)).join(',')}`);
  const trendOne = useTrendKey(machineId, versionId);

  return (
    <div>
      <div className="page-head">
        <div>
          <h3>{table.name}</h3>
          <p className="small muted">{t('online.watch.meta', { by: table.createdByName, at: updated })}</p>
        </div>
        <div className="row wrap">
          <button type="button" className="btn btn-small" onClick={onEdit}>
            {t('online.watch.edit')}
          </button>
          <button type="button" className="btn btn-small" onClick={trendAll} disabled={table.keys.length === 0}>
            <Icon name="sync" /> {t('online.trendThis')}
          </button>
        </div>
      </div>
      {!ready ? (
        <p className="notice notice-warn small">
          <Icon name="warn" /> {t('online.notReady')}
        </p>
      ) : (
        <p className="small muted">
          {t('online.samplingNote')} {t('online.samplingIs', { ms: sampling })}
        </p>
      )}
      {trendOne.error}
      <div className="table-wrap">
        <table className="table watch-table">
          <caption className="visually-hidden">{table.name}</caption>
          <thead>
            <tr>
              <th scope="col">{t('online.watch.col.name')}</th>
              <th scope="col">{t('online.watch.col.format')}</th>
              <th scope="col" className="num">
                {t('online.watch.col.value')}
              </th>
              <th scope="col" className="num">
                {t('online.watch.col.age')}
              </th>
              <th scope="col">
                <span className="visually-hidden">{t('online.watch.col.actions')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {table.keys.map((r) => {
              const cell = live.values.get(r.key);
              const stale = cell ? staleIn(live, cell, sampling) : false;
              return (
                <tr key={r.key} className={stale ? 'is-stale' : undefined}>
                  <th scope="row">
                    <Link to={xrefHref(machineId, versionId, r.key)} className="mono">
                      {r.label}
                    </Link>
                  </th>
                  <td>{t(FORMATS.find((f) => f.id === (r.format ?? 'auto'))!.label)}</td>
                  <td className="num">{ready ? <LiveValueView cell={cell} stale={stale} format={r.format} now={live.now} /> : '—'}</td>
                  <td className="num small">{cell ? formatAge(cellAge(cell, live.now), t) : '—'}</td>
                  <td>
                    <button type="button" className="btn btn-small" onClick={() => trendOne.run(r.key)} aria-label={t('online.trendKey', { label: r.label })}>
                      <Icon name="sync" /> {t('online.trend')}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function formatAge(ms: number, t: (k: MessageKey, v?: Record<string, string | number>) => string): string {
  if (ms < 10_000) return t('online.ageS', { s: (Math.round(ms / 100) / 10).toLocaleString() });
  if (ms < 120_000) return t('online.ageS', { s: Math.round(ms / 1000) });
  return t('online.ageMin', { m: Math.round(ms / 60_000) });
}

/** "Trenda detta" for one key: creates the trend (API checks the node exists) and opens it. */
export function useTrendKey(machineId: string, versionId: string) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const m = useMutation({
    mutationFn: (key: string) => api.createTrend(machineId, { key }),
    onSuccess: (tr) => {
      void qc.invalidateQueries({ queryKey: qk.trends(machineId) });
      navigate(`/machines/${encodeURIComponent(machineId)}/versions/${encodeURIComponent(versionId)}/online?view=trends&keys=${encodeURIComponent(tr.key)}`);
    },
  });
  return { run: (key: string) => m.mutate(key), error: m.isError ? <TrendError error={m.error} /> : null };
}

/** Trend creation errors: 400 not-mapped and 409 not-online get their own explanation. */
export function TrendError({ error }: { error: unknown }) {
  const { t } = useI18n();
  if (isApiError(error) && (error.code === 'not-mapped' || error.code === 'not-online'))
    return (
      <p className="notice notice-warn small" role="alert">
        <Icon name="warn" /> {t(error.code === 'not-mapped' ? 'online.trend.notMapped' : 'online.trend.notOnline')}
      </p>
    );
  return <ErrorBox error={error} />;
}

function WatchEditor({ machineId, versionId, table, onDone }: { machineId: string; versionId: string; table?: WatchTable; onDone: (w?: WatchTable) => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [name, setName] = useState(table?.name ?? '');
  const [rows, setRows] = useState<Row[]>(table?.keys ?? []);
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 250);
  const hits = useSearch(versionId, dq);
  const keyHits = (hits.data ?? []).filter((h) => h.xrefKey && /^(tag|db|addr):/.test(h.xrefKey));
  const save = useMutation({
    mutationFn: () => (table ? api.updateWatchTable(table.id, { name, keys: rows }) : api.createWatchTable(machineId, { name, keys: rows })),
    onSuccess: (w) => {
      void qc.invalidateQueries({ queryKey: qk.watchTables(machineId) });
      onDone(w);
    },
  });
  const del = useMutation({
    mutationFn: () => api.deleteWatchTable(table!.id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.watchTables(machineId) });
      onDone();
    },
  });
  const move = (i: number, d: -1 | 1) =>
    setRows((prev) => {
      const next = [...prev];
      const j = i + d;
      if (j < 0 || j >= next.length) return prev;
      [next[i], next[j]] = [next[j]!, next[i]!];
      return next;
    });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) save.mutate();
  };

  return (
    <form className="form watch-editor" onSubmit={submit}>
      <h3>{table ? t('online.watch.editTitle') : t('online.watch.new')}</h3>
      <label className="field">
        <span className="field-label">{t('online.watch.name')}</span>
        <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} />
      </label>
      {rows.length === 0 ? (
        <p className="muted small">{t('online.watch.noRows')}</p>
      ) : (
        <ol className="watch-rows">
          {rows.map((r, i) => (
            <li key={r.key} className="watch-row">
              <span className="mono">{r.label}</span>
              <label className="field field-inline">
                <span className="visually-hidden">{t('online.watch.col.format')}</span>
                <select value={r.format ?? 'auto'} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, format: e.target.value as LiveFormat } : x)))}>
                  {FORMATS.map((f) => (
                    <option key={f.id} value={f.id}>
                      {t(f.label)}
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" className="btn-icon" onClick={() => move(i, -1)} disabled={i === 0} aria-label={t('online.watch.up', { label: r.label })}>
                <span aria-hidden="true">↑</span>
              </button>
              <button type="button" className="btn-icon" onClick={() => move(i, 1)} disabled={i === rows.length - 1} aria-label={t('online.watch.down', { label: r.label })}>
                <span aria-hidden="true">↓</span>
              </button>
              <button type="button" className="btn-icon" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label={t('online.watch.remove', { label: r.label })}>
                <Icon name="close" />
              </button>
            </li>
          ))}
        </ol>
      )}
      <div className="field">
        <label className="field-label" htmlFor="watch-search">
          {t('online.watch.add')}
        </label>
        <div className="search-field">
          <Icon name="search" />
          <input id="watch-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('online.watch.searchPh')} />
        </div>
        {dq.length >= 2 &&
          (hits.isPending ? (
            <Loading />
          ) : keyHits.length === 0 ? (
            <p className="muted small">{t('online.watch.noHits')}</p>
          ) : (
            <ul className="hit-list">
              {keyHits.slice(0, 12).map((h) => {
                const added = rows.some((r) => r.key === h.xrefKey);
                return (
                  <li key={h.xrefKey}>
                    <button
                      type="button"
                      className="hit"
                      disabled={added}
                      onClick={() => setRows([...rows, { key: h.xrefKey!, label: h.detail ? `${h.label} (${h.detail.split('  ')[0]})` : h.label, format: 'auto' }])}
                    >
                      <Icon name="plus" /> <span className="mono">{h.label}</span> <span className="small muted">{h.detail}</span>
                      {added && <span className="small"> · {t('online.watch.added')}</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
          ))}
      </div>
      {save.isError && <ErrorBox error={save.error} />}
      {del.isError && <ErrorBox error={del.error} />}
      <div className="row wrap">
        <button type="submit" className="btn btn-primary" disabled={save.isPending || !name.trim()}>
          {t('app.save')}
        </button>
        <button type="button" className="btn" onClick={() => onDone()}>
          {t('app.cancel')}
        </button>
        {table && (
          <button type="button" className="btn btn-danger" onClick={() => window.confirm(t('online.watch.deleteConfirm', { name: table.name })) && del.mutate()} disabled={del.isPending}>
            {t('online.watch.delete')}
          </button>
        )}
      </div>
    </form>
  );
}

function WatchImport({ machineId, onDone }: { machineId: string; onDone: (w?: WatchTable) => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<WatchXmlPreview | null>(null);
  const [progress, setProgress] = useState(0);
  const imp = useMutation({
    mutationFn: () => api.importWatchTable(machineId, file!, setProgress),
    onSuccess: (w) => {
      void qc.invalidateQueries({ queryKey: qk.watchTables(machineId) });
      onDone(w);
    },
  });
  const pick = async (f: File | undefined) => {
    setFile(f ?? null);
    setPreview(f ? parseWatchTableXml(await f.text()) : null);
  };
  return (
    <div className="form watch-import">
      <h3>{t('online.watch.import')}</h3>
      <p className="small muted">{t('online.watch.importHelp')}</p>
      <label className="field">
        <span className="field-label">{t('online.watch.file')}</span>
        <input type="file" accept=".xml,application/xml,text/xml" onChange={(e) => void pick(e.target.files?.[0])} />
      </label>
      {preview &&
        (preview.error ? (
          <p className="notice notice-error small" role="alert">
            {preview.error === 'empty' ? t('online.watch.importEmpty') : t('online.watch.importNot')}
          </p>
        ) : (
          <>
            <p className="small">{t('online.watch.preview', { name: preview.name ?? file?.name ?? '', n: preview.rows.length })}</p>
            {preview.ignoredModify > 0 && (
              <p className="notice notice-info small">
                <Icon name="lock" /> {t('online.watch.ignoredModify', { n: preview.ignoredModify })}
              </p>
            )}
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">{t('online.watch.col.name')}</th>
                    <th scope="col">{t('online.watch.col.format')}</th>
                    <th scope="col">{t('online.watch.col.key')}</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((r, i) => (
                    <tr key={i}>
                      <td className="mono">{r.name}</td>
                      <td>{r.displayFormat ?? '—'}</td>
                      <td className="mono small">{r.key ?? t('online.watch.noKey')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ))}
      {imp.isPending && <progress className="progress" value={progress} max={1} />}
      {imp.isError && <ErrorBox error={imp.error} />}
      <div className="row wrap">
        <button type="button" className="btn btn-primary" disabled={!file || !!preview?.error || imp.isPending} onClick={() => imp.mutate()}>
          <Icon name="upload" /> {t('online.watch.importDo')}
        </button>
        <button type="button" className="btn" onClick={() => onDone()}>
          {t('app.cancel')}
        </button>
      </div>
    </div>
  );
}
