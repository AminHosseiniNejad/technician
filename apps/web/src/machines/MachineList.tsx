import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { Machine } from '@technician/api-contract';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { useMachines } from '../api/hooks';
import { useIsAdmin } from '../auth/AuthContext';
import { useI18n } from '../i18n';
import { formatDate, toolName } from '../util/format';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';
import { useDebounced } from '../util/useDebounced';
import { NewMachineForm } from './NewMachineForm';
import { BulkMachinesDialog, LabelSheetDialog } from './BulkDialogs';
import { statusBadgeKey } from '../sync/programSync';
import type { MachineSync } from '../sync/types';
import './machineLifecycle.css';

export function MachineList() {
  const { t } = useI18n();
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 250);
  const [showRetired, setShowRetired] = useState(false);
  const machines = useMachines(dq, showRetired ? 'include' : undefined);
  const admin = useIsAdmin();
  const [creating, setCreating] = useState(false);
  const [dialog, setDialog] = useState<'bulk' | 'labels' | null>(null);

  return (
    <div className="page">
      <div className="page-head">
        <h1>{t('machines.title')}</h1>
        <div className="row">
          <button type="button" className="btn" onClick={() => setDialog('labels')}>
            <Icon name="print" /> {t('labels.title')}
          </button>
          {admin && (
            <button type="button" className="btn" onClick={() => setDialog('bulk')}>
              <Icon name="plus" /> {t('bulk.title')}
            </button>
          )}
          {admin && !creating && (
            <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
              {t('machines.new')}
            </button>
          )}
        </div>
      </div>
      {dialog === 'bulk' && <BulkMachinesDialog onClose={() => setDialog(null)} />}
      {dialog === 'labels' && <LabelSheetDialog onClose={() => setDialog(null)} />}
      {creating && <NewMachineForm onDone={() => setCreating(false)} />}
      <div className="search-field">
        <Icon name="search" />
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t('machines.search')}
          aria-label={t('machines.search')}
        />
      </div>
      <label className="row small">
        <input type="checkbox" checked={showRetired} onChange={(e) => setShowRetired(e.target.checked)} /> {t('mlife.list.showRetired')}
      </label>
      {machines.isPending ? (
        <Loading />
      ) : machines.isError ? (
        <ErrorBox error={machines.error} onRetry={() => machines.refetch()} />
      ) : machines.data.length === 0 ? (
        <Empty>{t('machines.empty')}</Empty>
      ) : (
        <ul className="card-grid">
          {machines.data.map((m) => (
            <li key={m.id}>
              <MachineCard m={m} />
            </li>
          ))}
        </ul>
      )}
      {admin && showRetired && <DeletedMachines />}
    </div>
  );
}

/** v0.17 admin: the permanent record of deleted machines. */
function DeletedMachines() {
  const { t, locale } = useI18n();
  const q = useQuery({ queryKey: ['deleted-machines'], queryFn: () => api.listDeletedMachines() });
  return (
    <section className="mlife-deleted">
      <h2>{t('mlife.deleted.title')}</h2>
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : q.data.length === 0 ? (
        <p className="muted">{t('mlife.deleted.empty')}</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>{t('machines.title')}</th>
              <th>{t('mlife.deleted.when')}</th>
              <th>{t('mlife.deleted.by')}</th>
              <th>{t('mlife.deleted.reason')}</th>
              <th>{t('mlife.deleted.export')}</th>
            </tr>
          </thead>
          <tbody>
            {q.data.map((d) => (
              <tr key={d.machineId}>
                <td>
                  {d.name}
                  <div className="small muted">{[d.site, d.line, d.serial].filter(Boolean).join(' · ')}</div>
                </td>
                <td>{formatDate(d.deletedAt, locale)}</td>
                <td>{d.requestedByName}</td>
                <td>{d.reason ?? ''}</td>
                <td className="mono small" title={d.exportSha256}>
                  {d.exportSha256 ? `${d.exportSha256.slice(0, 16)}…` : '–'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function MachineCard({ m }: { m: Machine }) {
  const { t, locale } = useI18n();
  const v = m.latestVersion;
  const state = (m as MachineSync).programStatus;
  const badge = statusBadgeKey(state);
  return (
    <Link to={`/machines/${m.id}`} className={`card machine-card${m.retired ? ' is-retired' : ''}`}>
      <h2 className="card-title">{m.name}</h2>
      {m.retired && (
        <p>
          <span className="badge mlife-badge">{m.deletion ? t('mlife.deletion.badge', { date: formatDate(m.deletion.dueAt, locale) }) : t('mlife.retired.badge')}</span>
        </p>
      )}
      {badge && (
        <p>
          <span className={`badge program-badge program-badge-${state}`}>
            <Icon name={state === 'drift' ? 'sync' : state === 'no-version' ? 'upload' : state === 'unconfirmed' ? 'help' : 'warn'} /> {t(badge)}
          </span>
        </p>
      )}
      <p className="muted">{[m.site, m.line].filter(Boolean).join(' / ') || ' '}</p>
      {m.serial && (
        <p className="small">
          {t('machine.serial')}: <span className="mono">{m.serial}</span>
        </p>
      )}
      <div className="card-meta">
        {v ? (
          <p className="small">
            <span className="muted">{t('machines.latest')}:</span> #{v.seq} · {toolName(v.tool, v.toolVersion)} ·{' '}
            <span className="mono">{v.plc.cpuOrderNumber ?? '?'}</span> · {formatDate(v.createdAt, locale)}
          </p>
        ) : (
          <p className="small muted">{t('machines.noVersion')}</p>
        )}
        <p className="small">
          <Icon name="doc" /> {t('machines.documents', { n: m.documentCount })}
        </p>
      </div>
    </Link>
  );
}
