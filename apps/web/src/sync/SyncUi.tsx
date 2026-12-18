/** Small shared pieces of the program sync UI: copy button, paths, confirm dialog. */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import type { ProgramStatus } from '@technician/api-contract';
import { api, isApiError } from '../api/client';
import { qk } from '../api/hooks';
import { useI18n } from '../i18n';
import { Modal } from '../machines/BulkDialogs';
import { formatDateTime } from '../util/format';
import { ErrorBox, Icon } from '../util/Status';
import { isZeroHex, shortHex } from './programSync';

/** Copy button: `label` names what is copied (for screen readers); shows "Kopierad" for a moment. */
export function CopyButton({ text, label, visibleLabel }: { text: string; label: string; visibleLabel?: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };
  return (
    <button
      type="button"
      className="btn btn-small"
      onClick={() => void copy()}
      aria-label={visibleLabel ? undefined : copied ? `${label}: ${t('sync.checksum.copied')}` : label}
      title={visibleLabel ? undefined : label}
    >
      <Icon name={copied ? 'check' : 'copy'} />
      {visibleLabel && ` ${copied ? t('sync.checksum.copied') : visibleLabel}`}
    </button>
  );
}

/** Paths inside the machine page that keep the selected version in the URL. */
export function useMachinePaths() {
  const { machineId = '', versionId } = useParams();
  const base = versionId ? `/machines/${machineId}/versions/${versionId}` : `/machines/${machineId}`;
  return {
    machineId,
    upload: `${base}/history?upload=1`,
    history: `${base}/history`,
    entry: (entryId: string) => `${base}/logbook/${entryId}`,
  };
}

/** Hex with the full value in a tooltip, shortened on screen; "all zero" spelled out. */
export function Hex({ value }: { value: string | undefined }) {
  const { t } = useI18n();
  if (!value) return <span className="muted">–</span>;
  return (
    <span className="mono" title={value}>
      {shortHex(value)}
      {isZeroHex(value) && <span className="small muted"> ({t('sync.checksum.zero')})</span>}
    </span>
  );
}

/**
 * "Bekräfta att CPU:n kör version X": explains that this means TIA Portal's offline/online compare showed
 * no difference. Only stores the checksum the gateway already read; nothing goes to the PLC.
 */
export function ConfirmProgramDialog({
  machineId,
  versionId,
  versionLabel,
  status,
  onClose,
  onDone,
}: {
  machineId: string;
  versionId: string;
  versionLabel: string;
  status: ProgramStatus;
  onClose: () => void;
  onDone?: () => void;
}) {
  const { t, locale } = useI18n();
  const qc = useQueryClient();
  const confirm = useMutation({
    mutationFn: () => api.confirmProgram(machineId, versionId),
    onSuccess: (s) => {
      qc.setQueryData(qk.programStatus(machineId), s);
      void qc.invalidateQueries({ queryKey: ['machines'] });
      void qc.invalidateQueries({ queryKey: qk.machine(machineId) });
      void qc.invalidateQueries({ queryKey: qk.versions(machineId) });
      onDone?.();
      onClose();
    },
  });
  const cur = status.drift?.current;
  return (
    <Modal
      title={t('sync.confirm.title', { version: versionLabel })}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('app.cancel')}
          </button>
          <button type="button" className="btn btn-primary" disabled={confirm.isPending} onClick={() => confirm.mutate()}>
            <Icon name="check" /> {confirm.isPending ? t('app.saving') : t('sync.confirm.submit', { version: versionLabel })}
          </button>
        </>
      }
    >
      <p>
        <strong>{t('sync.confirm.what', { version: versionLabel })}</strong>
      </p>
      <p>{t('sync.confirm.effect', { version: versionLabel })}</p>
      {cur && (
        <dl className="kv">
          <dt>{t('sync.confirm.current')}</dt>
          <dd className="checksum-lines">
            <span>
              {t('sync.checksum.standard')}: <Hex value={cur.standard} />
            </span>
            {cur.safety !== undefined && (
              <span>
                {t('sync.checksum.safety')}: <Hex value={cur.safety} />
              </span>
            )}
            <span className="small muted">{t('sync.checksum.read', { date: formatDateTime(cur.at, locale), quality: cur.quality })}</span>
          </dd>
        </dl>
      )}
      <p className="notice notice-info small">
        <Icon name="shield" /> {t('sync.confirm.noWrite')}
      </p>
      {confirm.isError &&
        (isApiError(confirm.error, 409) ? (
          <p className="notice notice-warn" role="alert">
            <Icon name="warn" /> {t('sync.confirm.noValue')}
          </p>
        ) : (
          <ErrorBox error={confirm.error} />
        ))}
    </Modal>
  );
}
