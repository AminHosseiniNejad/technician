import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../api/client';
import { qk, useMachines, useOpenEntries } from '../api/hooks';
import { useUser } from '../auth/AuthContext';
import { useT } from '../i18n';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';
import { useOnline } from '../util/useOnline';
import { EntryCard } from './EntryCard';
import { groupShift, needsAck } from './links';
import { entryPath } from './paths';

/** Shift view: open entries of all machines, unacknowledged handovers first. */
export function ShiftPage() {
  const t = useT();
  const open = useOpenEntries();
  const machines = useMachines('');
  const user = useUser();
  const online = useOnline();
  const qc = useQueryClient();
  const ack = useMutation({
    mutationFn: (id: string) => api.acknowledgeEntry(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.logbook }),
  });
  const me = { id: user?.id ?? '', name: user?.displayName ?? '' };
  const nameOf = (mid: string) => machines.data?.find((m) => m.id === mid);

  return (
    <div className="page shift-page">
      <div className="page-head">
        <h1>{t('shift.title')}</h1>
        <button type="button" className="btn-icon" onClick={() => void open.refetch()} aria-label={t('app.retry')} title={t('app.retry')}>
          <Icon name="sync" />
        </button>
      </div>
      <p className="muted">{t('shift.intro')}</p>
      {open.isPending ? (
        <Loading />
      ) : open.isError ? (
        <ErrorBox error={open.error} onRetry={() => open.refetch()} />
      ) : open.data.length === 0 ? (
        <Empty>{t('shift.empty')}</Empty>
      ) : (
        groupShift(open.data, me).map((g) => {
          const m = nameOf(g.machineId);
          return (
            <section key={g.machineId} className="shift-group" aria-labelledby={`shift-${g.machineId}`}>
              <header className="shift-group-head">
                <h2 id={`shift-${g.machineId}`}>{m?.name ?? g.machineId}</h2>
                {m && (m.site || m.line) && <span className="muted small">{[m.site, m.line].filter(Boolean).join(' / ')}</span>}
                {g.toAck > 0 && (
                  <span className="badge badge-ack">
                    <Icon name="warn" /> {t('shift.toAck', { n: g.toAck })}
                  </span>
                )}
                <Link className="btn btn-small" to={`/machines/${encodeURIComponent(g.machineId)}/logbook`}>
                  <Icon name="book" /> {t('shift.openLog')}
                </Link>
              </header>
              <ul className="entry-list">
                {g.entries.map((e) => (
                  <li key={e.id}>
                    <EntryCard
                      entry={e}
                      href={entryPath(e.machineId, e.id)}
                      latestVersionId={m?.latestVersion?.id}
                      actions={
                        needsAck(e, me) ? (
                          <button
                            type="button"
                            className="btn btn-primary"
                            disabled={!online || (ack.isPending && ack.variables === e.id)}
                            onClick={() => ack.mutate(e.id)}
                          >
                            <Icon name="check" /> {t('log.ack')}
                          </button>
                        ) : e.type === 'handover' && e.acknowledgements.length > 0 ? (
                          <span className="small muted">
                            <Icon name="check" /> {t('log.acks')}: {e.acknowledgements.map((a) => a.userName).join(', ')}
                          </span>
                        ) : undefined
                      }
                    />
                  </li>
                ))}
              </ul>
            </section>
          );
        })
      )}
      {ack.isError && <ErrorBox error={ack.error} />}
    </div>
  );
}
