import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { Machine } from '@technician/api-contract';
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

export function MachineList() {
  const { t } = useI18n();
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 250);
  const machines = useMachines(dq);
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
    </div>
  );
}

function MachineCard({ m }: { m: Machine }) {
  const { t, locale } = useI18n();
  const v = m.latestVersion;
  const state = (m as MachineSync).programStatus;
  const badge = statusBadgeKey(state);
  return (
    <Link to={`/machines/${m.id}`} className="card machine-card">
      <h2 className="card-title">{m.name}</h2>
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
