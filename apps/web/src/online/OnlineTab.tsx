import { useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { api } from '../api/client';
import { useMachine, useOnlineConfig, useVersions } from '../api/hooks';
import { useIsAdmin } from '../auth/AuthContext';
import { useI18n, useT, type MessageKey } from '../i18n';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';
import { AdminSetup, pairingText } from './AdminSetup';
import { downloadText, launcherScript } from './gatewayLauncher';
import { EventsView } from './EventsView';
import { StatusCard } from './StatusCard';
import { TrendsView } from './TrendsView';
import { WatchTablesView } from './WatchTablesView';
import { WriteView } from '../write/WriteView';
import { AlarmTreeView } from './AlarmTreeView';
import { ArchiveView } from './ArchiveView';

type View = 'status' | 'watch' | 'trends' | 'alarms' | 'archive' | 'events' | 'write' | 'admin';
const VIEWS: { id: View; label: MessageKey; admin?: boolean }[] = [
  { id: 'status', label: 'online.view.status' },
  { id: 'watch', label: 'online.view.watch' },
  { id: 'trends', label: 'online.view.trends' },
  { id: 'alarms', label: 'alarmtree.view' },
  { id: 'archive', label: 'archive.view' },
  { id: 'events', label: 'online.view.events' },
  { id: 'write', label: 'write.view' },
  { id: 'admin', label: 'online.view.admin', admin: true },
];

/**
 * v0.14 admin: "Start gateway" downloads a launcher for the PC next to the PLC, with a fresh one-time pairing code
 * (the code replaces earlier unused ones). The gateway itself stays a separate program on the plant side.
 */
function StartGateway({ machineId }: { machineId: string }) {
  const { t, locale } = useI18n();
  const machine = useMachine(machineId);
  const [open, setOpen] = useState(false);
  const make = useMutation({
    mutationFn: () => api.createGatewayPairing(machineId),
    onSuccess: (p) => {
      const script = launcherScript({ machineName: machine.data?.name ?? 'machine', pairingText: pairingText(window.location.origin, p.code), expiresAt: p.expiresAt });
      downloadText('start-technician-gateway.cmd', script);
    },
  });
  if (!open) {
    return (
      <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}>
        <Icon name="sync" /> {t('online.start.button')}
      </button>
    );
  }
  return (
    <div className="card start-gateway" role="dialog" aria-label={t('online.start.title')}>
      <h3 className="h4">{t('online.start.title')}</h3>
      <ol className="small">
        <li>{t('online.start.step1')}</li>
        <li>{t('online.start.step2')}</li>
        <li>{t('online.start.step3')}</li>
        <li>{t('online.start.step4')}</li>
      </ol>
      {make.isSuccess && (
        <p className="small" role="status">
          {t('online.start.downloaded', { at: new Date(make.data.expiresAt).toLocaleTimeString(locale === 'sv' ? 'sv-SE' : 'en-GB') })}
        </p>
      )}
      {make.isError && <ErrorBox error={make.error} />}
      <div className="row wrap">
        <button type="button" className="btn btn-primary" disabled={make.isPending} onClick={() => make.mutate()}>
          <Icon name="download" /> {t('online.start.download')}
        </button>
        <button type="button" className="btn" onClick={() => setOpen(false)}>
          {t('online.start.close')}
        </button>
      </div>
    </div>
  );
}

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

/**
 * "Online": live data of an S7-1500 (status, watch tables, trends, PLC alarms, setup), read only. v0.12: writing
 * values is the separate, locked "Write values" view (write right, password + passkey, four eyes).
 */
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
        {c && isAdmin && <StartGateway machineId={machineId} />}
      </div>
      <p className="notice notice-info online-banner" role="note">
        <Icon name="lock" /> <span>
          <strong>{t('online.readOnly')}</strong> {t('online.intro')}
        </span>
      </p>
      {c && (
        <div className="seg online-views" role="group" aria-label={t('online.views')}>
          {views.map((v) => (
            <button key={v.id} type="button" className="seg-btn" aria-pressed={view === v.id} onClick={() => set({ view: v.id, table: undefined, sub: undefined, node: undefined, keys:v.id === 'trends' ? params.get('keys') ?? undefined : undefined })}>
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
      ) : view === 'alarms' ? (
        <AlarmTreeView machineId={machineId} versionId={versionId} />
      ) : view === 'archive' ? (
        <ArchiveView machineId={machineId} versionId={versionId} />
      ) : view === 'write' ? (
        <WriteView machineId={machineId} />
      ) : view === 'events' ? (
        <EventsView machineId={machineId} versionId={versionId} config={c} />
      ) : (
        <StatusCard machineId={machineId} config={c} />
      )}
    </div>
  );
}
