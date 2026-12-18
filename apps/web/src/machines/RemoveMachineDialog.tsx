/**
 * Admin: remove a machine. Shows first what is deleted with it and what prevents removal (logbook entries and
 * maintenance annexes are kept, so is their machine); the admin types the machine's name to confirm.
 */
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Machine, MachineRemoval } from '@technician/api-contract';
import { api } from '../api/client';
import { useI18n, type MessageKey } from '../i18n';
import { ErrorBox, Loading } from '../util/Status';
import { Modal } from './BulkDialogs';

const COUNTS: [keyof Omit<MachineRemoval['deletes'], 'onlineConnection'>, MessageKey][] = [
  ['versions', 'machine.remove.versions'],
  ['documents', 'machine.remove.documents'],
  ['loopChecks', 'machine.remove.loopChecks'],
  ['alarmDatasets', 'machine.remove.alarmDatasets'],
  ['documentDrafts', 'machine.remove.drafts'],
  ['automations', 'machine.remove.automations'],
  ['uploadTokens', 'machine.remove.tokens'],
];

export function RemoveMachineDialog({ machine, onClose }: { machine: Machine; onClose: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [typed, setTyped] = useState('');
  const check = useQuery({ queryKey: ['machine', machine.id, 'removal'], queryFn: () => api.getMachineRemoval(machine.id), gcTime: 0 });
  const remove = useMutation({
    mutationFn: () => api.deleteMachine(machine.id),
    onSuccess: async () => {
      qc.removeQueries({ queryKey: ['machine', machine.id] });
      await qc.invalidateQueries();
      navigate('/', { replace: true });
    },
  });
  const r = check.data;
  const confirmed = typed.trim() === machine.name.trim();
  const items = r ? COUNTS.filter(([k]) => r.deletes[k] > 0).map(([k, label]) => t(label, { n: r.deletes[k] })) : [];
  if (r?.deletes.onlineConnection) items.push(t('machine.remove.online'));

  return (
    <Modal
      title={t('machine.remove.title', { name: machine.name })}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('machine.remove.cancel')}
          </button>
          {r?.canRemove && (
            <button type="button" className="btn btn-danger" disabled={!confirmed || remove.isPending} onClick={() => remove.mutate()}>
              {t('machine.remove.confirm')}
            </button>
          )}
        </>
      }
    >
      {check.isPending && <Loading />}
      {check.isError && <ErrorBox error={check.error} onRetry={() => check.refetch()} />}
      {r && !r.canRemove && (
        <>
          <p role="alert">{t('machine.remove.blocked')}</p>
          <ul>
            {r.blockers.logbookEntries > 0 && <li>{t('machine.remove.logbook', { n: r.blockers.logbookEntries })}</li>}
            {r.blockers.maintenanceAnnexes > 0 && <li>{t('machine.remove.annexes', { n: r.blockers.maintenanceAnnexes })}</li>}
          </ul>
          <p className="small muted">{t('machine.remove.blockedWhy')}</p>
        </>
      )}
      {r?.canRemove && (
        <>
          <p>{t('machine.remove.intro')}</p>
          {items.length > 0 ? (
            <ul>
              {items.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          ) : (
            <p className="small muted">{t('machine.remove.empty')}</p>
          )}
          <p className="small muted">{t('machine.remove.kept')}</p>
          <label className="field">
            <span>{t('machine.remove.typeName', { name: machine.name })}</span>
            <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
          </label>
        </>
      )}
      {remove.isError && <ErrorBox error={remove.error} />}
    </Modal>
  );
}
