import { useRef, useState, type KeyboardEvent } from 'react';
import { Link, Navigate, Outlet, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useHmiDevices, useMachine, useVersions } from '../api/hooks';
import { useI18n, type MessageKey } from '../i18n';
import { formatDate } from '../util/format';
import { ErrorBox, Icon, Loading } from '../util/Status';
import { ProgramStatusBanner } from '../sync/ProgramStatusBanner';
import { useAssistantStatus } from '../assistant/AssistantPage';
import { useUser } from '../auth/AuthContext';
import { RemoveMachineDialog, RetiredBanner } from './RemoveMachineDialog';

type TabId = 'blocks' | 'hmi' | 'logbook' | 'alarms' | 'online' | 'history' | 'documents' | 'annex' | 'hardware' | 'io' | 'compliance' | 'assistant';
const TABS: { id: TabId; label: MessageKey; needsVersion: boolean }[] = [
  { id: 'blocks', label: 'machine.tab.code', needsVersion: true },
  { id: 'hmi', label: 'machine.tab.hmi', needsVersion: true },
  { id: 'logbook', label: 'machine.tab.logbook', needsVersion: false },
  { id: 'alarms', label: 'machine.tab.alarms', needsVersion: false },
  { id: 'online', label: 'machine.tab.online', needsVersion: false },
  { id: 'history', label: 'machine.tab.versions', needsVersion: false },
  { id: 'documents', label: 'machine.tab.documents', needsVersion: false },
  { id: 'annex', label: 'machine.tab.annex', needsVersion: false },
  { id: 'hardware', label: 'machine.tab.hardware', needsVersion: true },
  { id: 'io', label: 'machine.tab.io', needsVersion: true },
  { id: 'compliance', label: 'machine.tab.compliance', needsVersion: false },
  // v0.14: the assistant about this machine (offered when the AI is on, and to admins to switch it on)
  { id: 'assistant', label: 'ai.title', needsVersion: false },
];

function activeTab(pathname: string): TabId {
  if (/\/logbook(\/|$)/.test(pathname)) return 'logbook';
  if (/\/alarms$/.test(pathname)) return 'alarms';
  if (/\/online$/.test(pathname)) return 'online';
  if (/\/hardware$/.test(pathname)) return 'hardware';
  if (/\/versions\/[^/]+\/io(\/|$)/.test(pathname)) return 'io';
  if (/\/versions\/[^/]+\/hmi$/.test(pathname)) return 'hmi';
  if (/\/compliance$/.test(pathname)) return 'compliance';
  if (/\/documents$/.test(pathname)) return 'documents';
  if (/\/annex(\/|$)/.test(pathname)) return 'annex';
  if (/\/history$/.test(pathname)) return 'history';
  if (/\/assistant$/.test(pathname)) return 'assistant';
  return 'blocks';
}

export function MachinePage() {
  const { t, locale } = useI18n();
  const { machineId = '', versionId } = useParams();
  const ai = useAssistantStatus();
  const user = useUser();
  const [removing, setRemoving] = useState(false);
  const machine = useMachine(machineId);
  const versions = useVersions(machineId);
  const loc = useLocation();
  const navigate = useNavigate();
  const tabsRef = useRef<HTMLDivElement>(null);
  // The HMI tab is only offered for versions with HMI devices (v0.7).
  const hmi = useHmiDevices(versionId ?? versions.data?.[0]?.id ?? '');

  if (machine.isPending) return <Loading />;
  if (machine.isError) return <ErrorBox error={machine.error} onRetry={() => machine.refetch()} />;
  const m = machine.data;
  const latest = versions.data?.[0];
  const vid = versionId ?? latest?.id;
  const current = activeTab(loc.pathname);
  const href = (tab: TabId) => (vid ? `/machines/${machineId}/versions/${vid}/${tab}` : `/machines/${machineId}/${tab}`);

  const onVersion = (newId: string) => {
    if (versionId) navigate(loc.pathname.replace(`/versions/${versionId}`, `/versions/${newId}`) + loc.search);
    else navigate(`/machines/${machineId}/versions/${newId}/${current}`);
  };

  const onTabKey = (e: KeyboardEvent) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    const tabs = [...(tabsRef.current?.querySelectorAll<HTMLElement>('[role="tab"]:not([aria-disabled="true"])') ?? [])];
    const i = tabs.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    tabs[next]?.focus();
    e.preventDefault();
  };

  return (
    <div className="machine-page">
      <header className="machine-head">
        <div className="machine-title">
          <h1>{m.name}</h1>
          <p className="muted">
            {[m.site, m.line].filter(Boolean).join(' / ')}
            {m.serial && (
              <>
                {' · '}
                {t('machine.serial')} <span className="mono">{m.serial}</span>
              </>
            )}
          </p>
        </div>
        <div className="machine-actions">
          {versions.data && versions.data.length > 0 && (
            <label className="field field-inline">
              <span>{t('machine.version')}</span>
              <select value={vid} onChange={(e) => onVersion(e.target.value)}>
                {versions.data.map((v) => (
                  <option key={v.id} value={v.id}>
                    #{v.seq} {v.label ? `${v.label} ` : ''}({formatDate(v.createdAt, locale)})
                  </option>
                ))}
              </select>
            </label>
          )}
          <Link to={`/machines/${machineId}/qr`} target="_blank" rel="noopener" className="btn">
            <Icon name="print" /> {t('machine.printQr')}
          </Link>
          {ai.data?.enabled && (
            <Link to={href('assistant')} className="btn">
              <Icon name="help" /> {t('ai.askAbout')}
            </Link>
          )}
          {user?.role === 'admin' && (
            <button type="button" className="btn" onClick={() => setRemoving(true)}>
              <Icon name="cross" /> {t('mlife.button')}
            </button>
          )}
        </div>
      </header>
      {removing && <RemoveMachineDialog machine={m} onClose={() => setRemoving(false)} />}
      <RetiredBanner machine={m} admin={user?.role === 'admin'} />
      <ProgramStatusBanner machineId={machineId} />
      <div className="tabs" role="tablist" aria-label={t('machine.tabs')} ref={tabsRef} onKeyDown={onTabKey}>
        {TABS.filter(
          (tab) =>
            (tab.id !== 'hmi' || (hmi.data?.length ?? 0) > 0 || current === 'hmi') &&
            (tab.id !== 'assistant' || ai.data?.enabled || (user?.role === 'admin' && ai.data?.available) || current === 'assistant'),
        ).map((tab) => {
          const disabled = tab.needsVersion && !vid;
          const selected = current === tab.id;
          if (disabled)
            return (
              <span key={tab.id} role="tab" aria-disabled="true" aria-selected="false" className="tab tab-disabled">
                {t(tab.label)}
              </span>
            );
          return (
            <Link key={tab.id} role="tab" aria-selected={selected} tabIndex={selected ? 0 : -1} className={`tab${selected ? ' tab-active' : ''}`} to={href(tab.id)}>
              {t(tab.label)}
            </Link>
          );
        })}
      </div>
      <div className="tab-panel" role="tabpanel">
        <Outlet />
      </div>
    </div>
  );
}

export function MachineIndexRedirect() {
  const { machineId = '' } = useParams();
  const versions = useVersions(machineId);
  if (versions.isPending) return <Loading />;
  if (versions.isError) return <ErrorBox error={versions.error} />;
  const latest = versions.data[0];
  return <Navigate to={latest ? `/machines/${machineId}/versions/${latest.id}/blocks` : `/machines/${machineId}/history`} replace />;
}
