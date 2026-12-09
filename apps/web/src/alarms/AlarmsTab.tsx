import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useParams, useSearchParams } from 'react-router-dom';
import type { AlarmDataset } from '@technician/api-contract';
import { api } from '../api/client';
import { qk, useAlarmDataset, useAlarmDatasets, useVersions } from '../api/hooks';
import { useIsAdmin } from '../auth/AuthContext';
import { useI18n, type MessageKey } from '../i18n';
import { formatDateTime } from '../util/format';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';
import { DatasetSetup, NewDatasetForm } from './DatasetSetup';
import { KpiView } from './KpiView';
import { StopsView } from './StopsView';
import { TimelineView } from './TimelineView';
import { pct } from './alarmUtil';

type View = 'stops' | 'timeline' | 'kpis' | 'setup';
const VIEWS: { id: View; label: MessageKey }[] = [
  { id: 'stops', label: 'alarm.view.stops' },
  { id: 'timeline', label: 'alarm.view.timeline' },
  { id: 'kpis', label: 'alarm.view.kpis' },
  { id: 'setup', label: 'alarm.view.setup' },
];

/** "Larm": offline alarm and stop analysis ("Varför stannade den?") per alarm dataset. */
export function AlarmsTab() {
  const { t } = useI18n();
  const { machineId = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const isAdmin = useIsAdmin();
  const list = useAlarmDatasets(machineId);
  const [creating, setCreating] = useState(false);

  const dsId = params.get('ds') ?? list.data?.[0]?.id;
  const set = (patch: Record<string, string | undefined>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: true });
  };

  if (list.isPending) return <Loading />;
  if (list.isError) return <ErrorBox error={list.error} onRetry={() => list.refetch()} />;

  return (
    <div className="page-section alarms-tab">
      <div className="page-head">
        <h2>{t('alarm.title')}</h2>
        <div className="row wrap">
          {list.data.length > 1 && (
            <label className="field field-inline">
              <span>{t('alarm.dataset')}</span>
              <select value={dsId} onChange={(e) => set({ ds: e.target.value, view: undefined, alarm: undefined })}>
                {list.data.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {isAdmin && (
            <button type="button" className="btn" onClick={() => setCreating(!creating)} aria-expanded={creating}>
              <Icon name="plus" /> {t('alarm.newDataset')}
            </button>
          )}
        </div>
      </div>
      <p className="muted small">{t('alarm.intro')}</p>
      {creating && (
        <NewDatasetForm
          machineId={machineId}
          onDone={(d) => {
            setCreating(false);
            if (d) set({ ds: d.id, view: 'setup' });
          }}
        />
      )}
      {list.data.length === 0 ? (
        !creating && <Empty>{isAdmin ? t('alarm.noDatasetsAdmin') : t('alarm.noDatasets')}</Empty>
      ) : dsId ? (
        <DatasetView key={dsId} datasetId={dsId} view={params.get('view') as View | null} setView={(v) => set({ view: v, alarm: undefined, at: undefined })} />
      ) : null}
    </div>
  );
}

function DatasetView({ datasetId, view, setView }: { datasetId: string; view: View | null; setView: (v: View) => void }) {
  const { t, locale } = useI18n();
  const ds = useAlarmDataset(datasetId);
  const versions = useVersions(ds.data?.machineId ?? '');
  const qc = useQueryClient();
  // Running the analysis is an admin action in the API (403 for technicians).
  const isAdmin = useIsAdmin();
  const analyse = useMutation({
    mutationFn: () => api.analyseDataset(datasetId),
    onSuccess: (d) => {
      qc.setQueryData(qk.alarmDataset(datasetId), d);
      void qc.invalidateQueries({ queryKey: qk.alarmDataset(datasetId) });
      void qc.invalidateQueries({ queryKey: qk.alarmDatasets(d.machineId) });
      setView('stops');
    },
  });

  if (ds.isPending) return <Loading />;
  if (ds.isError) return <ErrorBox error={ds.error} onRetry={() => ds.refetch()} />;
  const d = ds.data;
  const analysed = !!d.analysedAt;
  const current: View = view ?? (analysed ? 'stops' : 'setup');
  const version = versions.data?.find((v) => v.id === d.versionId);
  const canAnalyse = d.files.some((f) => f.kind === 'alarm-log');

  return (
    <section className="dataset" aria-labelledby="ds-title">
      <header className="panel dataset-head">
        <div>
          <h3 id="ds-title">{d.name}</h3>
          <p className="muted small">
            {t('alarm.programVersion')}: {version ? `#${version.seq}${version.label ? ` ${version.label}` : ''}` : d.versionId} · {t('alarm.timezone')}: {d.timezone} ·{' '}
            {analysed ? t('alarm.analysedAt', { at: formatDateTime(d.analysedAt, locale) }) : t('alarm.notAnalysed')}
          </p>
          {d.summary && analysed && <DatasetSummary d={d} />}
        </div>
        {isAdmin && <div className="row wrap">
          <button type="button" className="btn btn-primary" disabled={!canAnalyse || analyse.isPending} onClick={() => analyse.mutate()} title={canAnalyse ? undefined : t('alarm.needLog')}>
            <Icon name="sync" /> {analyse.isPending ? t('alarm.analysing') : t('alarm.analyse')}
          </button>
        </div>}
        {analyse.isError && <ErrorBox error={analyse.error} />}
      </header>
      <div className="seg alarm-views" role="group" aria-label={t('alarm.views')}>
        {VIEWS.map((v) => (
          <button key={v.id} type="button" className="seg-btn" aria-pressed={current === v.id} onClick={() => setView(v.id)} disabled={v.id !== 'setup' && !analysed}>
            {t(v.label)}
          </button>
        ))}
      </div>
      {current === 'setup' || !analysed ? (
        <DatasetSetup dataset={d} />
      ) : current === 'timeline' ? (
        <TimelineView dataset={d} />
      ) : current === 'kpis' ? (
        <KpiView dataset={d} />
      ) : (
        <StopsView dataset={d} />
      )}
    </section>
  );
}

function DatasetSummary({ d }: { d: AlarmDataset }) {
  const { t } = useI18n();
  const s = d.summary!;
  return (
    <ul className="stat-tiles stat-tiles-compact">
      <li className="stat-tile">
        <span className="stat-value">{s.occurrences}</span>
        <span className="stat-label">{t('alarm.sum.occurrences')}</span>
      </li>
      <li className="stat-tile">
        <span className="stat-value">{s.stops}</span>
        <span className="stat-label">{t('alarm.sum.stops')}</span>
      </li>
      <li className="stat-tile">
        <span className="stat-value">{s.x1}</span>
        <span className="stat-label">{t('alarm.sum.x1')}</span>
      </li>
      <li className="stat-tile">
        <span className="stat-value">{s.x2}</span>
        <span className="stat-label">{t('alarm.sum.x2')}</span>
      </li>
      <li className="stat-tile">
        <span className="stat-value">{pct(s.hiddenShare)}</span>
        <span className="stat-label">{t('alarm.sum.hidden')}</span>
      </li>
    </ul>
  );
}
