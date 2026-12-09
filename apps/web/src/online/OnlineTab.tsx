import { useParams, useSearchParams } from 'react-router-dom';
import { useOnlineConfig, useVersions } from '../api/hooks';
import { useIsAdmin } from '../auth/AuthContext';
import { useT, type MessageKey } from '../i18n';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';
import { AdminSetup } from './AdminSetup';
import { EventsView } from './EventsView';
import { StatusCard } from './StatusCard';
import { TrendsView } from './TrendsView';
import { WatchTablesView } from './WatchTablesView';

type View = 'status' | 'watch' | 'trends' | 'events' | 'admin';
const VIEWS: { id: View; label: MessageKey; admin?: boolean }[] = [
  { id: 'status', label: 'online.view.status' },
  { id: 'watch', label: 'online.view.watch' },
  { id: 'trends', label: 'online.view.trends' },
  { id: 'events', label: 'online.view.events' },
  { id: 'admin', label: 'online.view.admin', admin: true },
];

/** Hook for sub-views: URL search params as a small state store. */
export function useParamState(): [URLSearchParams, (patch: Record<string, string | undefined>) => void] {
  const [params, setParams] = useSearchParams();
  const set = (patch: Record<string, string | undefined>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined || v === '') next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: true });
  };
  return [params, set];
}

/** "Online": read-only live data of an S7-1500 (status, watch tables, trends, PLC alarms, setup). */
export function OnlineTab() {
  const t = useT();
  const { machineId = '', versionId: routeVersion } = useParams();
  const versions = useVersions(machineId);
  const versionId = routeVersion ?? versions.data?.[0]?.id ?? '';
  const isAdmin = useIsAdmin();
  const config = useOnlineConfig(machineId);
  const [params, set] = useParamState();

  if (config.isPending) return <Loading />;
  if (config.isError) return <ErrorBox error={config.error} onRetry={() => config.refetch()} />;
  const c = config.data;
  const views = VIEWS.filter((v) => !v.admin || isAdmin);
  const requested = params.get('view') as View | null;
  const view: View = !c ? (isAdmin ? 'admin' : 'status') : requested && views.some((v) => v.id === requested) ? requested : 'status';

  return (
    <div className="page-section online-tab">
      <div className="page-head">
        <h2>{t('online.title')}</h2>
      </div>
      <p className="notice notice-info online-banner" role="note">
        <Icon name="lock" /> <span>
          <strong>{t('online.readOnly')}</strong> {t('online.intro')}
        </span>
      </p>
      {c && (
        <div className="seg online-views" role="group" aria-label={t('online.views')}>
          {views.map((v) => (
            <button key={v.id} type="button" className="seg-btn" aria-pressed={view === v.id} onClick={() => set({ view: v.id, table: undefined, keys: v.id === 'trends' ? params.get('keys') ?? undefined : undefined })}>
              {t(v.label)}
            </button>
          ))}
        </div>
      )}
      {!c ? (
        isAdmin ? (
          <AdminSetup machineId={machineId} config={null} />
        ) : (
          <Empty>{t('online.none')}</Empty>
        )
      ) : view === 'admin' ? (
        <AdminSetup machineId={machineId} config={c} />
      ) : view === 'watch' ? (
        <WatchTablesView machineId={machineId} versionId={versionId} config={c} />
      ) : view === 'trends' ? (
        <TrendsView machineId={machineId} versionId={versionId} config={c} />
      ) : view === 'events' ? (
        <EventsView machineId={machineId} versionId={versionId} config={c} />
      ) : (
        <StatusCard machineId={machineId} config={c} />
      )}
    </div>
  );
}
