/**
 * Upload tokens for the export helper (admin, Versioner tab): list, create (token shown once with a
 * ready-to-paste PowerShell command line and a short how-to), revoke with confirmation.
 */
import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { UploadToken, UploadTokenCreated } from '@technician/api-contract';
import { api } from '../api/client';
import { qk, useUploadTokens } from '../api/hooks';
import { useI18n } from '../i18n';
import { Modal } from '../machines/BulkDialogs';
import { formatDateTime } from '../util/format';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';
import { buildHelperCommand } from './programSync';
import { CopyButton } from './SyncUi';

export function UploadTokens({ machineId }: { machineId: string }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const tokens = useUploadTokens(machineId);
  const [name, setName] = useState('');
  const [created, setCreated] = useState<UploadTokenCreated | null>(null);

  const refresh = () => void qc.invalidateQueries({ queryKey: qk.uploadTokens(machineId) });
  const create = useMutation({
    mutationFn: () => api.createUploadToken(machineId, name.trim()),
    onSuccess: (tok) => {
      setCreated(tok);
      setName('');
      refresh();
    },
  });
  const revoke = useMutation({ mutationFn: (id: string) => api.revokeUploadToken(id), onSuccess: refresh });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) create.mutate();
  };
  const askRevoke = (tok: UploadToken) => {
    if (window.confirm(t('sync.tokens.revokeConfirm', { name: tok.name }))) revoke.mutate(tok.id);
  };

  return (
    <details className="panel upload-tokens">
      <summary>{t('sync.tokens.title')}</summary>
      <p className="small muted">{t('sync.tokens.intro')}</p>
      {tokens.isPending ? (
        <Loading />
      ) : tokens.isError ? (
        <ErrorBox error={tokens.error} onRetry={() => tokens.refetch()} />
      ) : tokens.data.length === 0 ? (
        <Empty>{t('sync.tokens.empty')}</Empty>
      ) : (
        <TokenTable tokens={tokens.data} onRevoke={askRevoke} busyId={revoke.isPending ? revoke.variables : undefined} />
      )}
      {revoke.isError && <ErrorBox error={revoke.error} />}
      <form className="row wrap token-new" onSubmit={submit}>
        <label className="field field-inline">
          <span>{t('sync.tokens.new')}</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('sync.tokens.namePh')} maxLength={120} autoComplete="off" />
        </label>
        <button className="btn btn-primary" disabled={!name.trim() || create.isPending}>
          <Icon name="plus" /> {t('sync.tokens.create')}
        </button>
      </form>
      {create.isError && <ErrorBox error={create.error} />}
      {created && <TokenCreatedDialog token={created} onClose={() => setCreated(null)} />}
    </details>
  );
}

function TokenTable({ tokens, onRevoke, busyId }: { tokens: UploadToken[]; onRevoke: (t: UploadToken) => void; busyId?: string }) {
  const { t, locale } = useI18n();
  return (
    <div className="table-wrap">
      <table className="table table-cards">
        <thead>
          <tr>
            <th scope="col">{t('sync.tokens.name')}</th>
            <th scope="col">{t('sync.tokens.created')}</th>
            <th scope="col">{t('sync.tokens.lastUsed')}</th>
            <th scope="col">{t('sync.tokens.status')}</th>
            <th scope="col">
              <span className="visually-hidden">{t('users.actions')}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {tokens.map((tok) => (
            <tr key={tok.id} className={tok.revokedAt ? 'is-revoked' : undefined}>
              <td data-label={t('sync.tokens.name')}>{tok.name}</td>
              <td data-label={t('sync.tokens.created')}>{t('sync.tokens.createdBy', { date: formatDateTime(tok.createdAt, locale), name: tok.createdByName })}</td>
              <td data-label={t('sync.tokens.lastUsed')}>{tok.lastUsedAt ? formatDateTime(tok.lastUsedAt, locale) : t('sync.tokens.never')}</td>
              <td data-label={t('sync.tokens.status')}>
                {tok.revokedAt ? (
                  <span className="badge">
                    <Icon name="stop" /> {t('sync.tokens.revoked', { date: formatDateTime(tok.revokedAt, locale) })}
                  </span>
                ) : (
                  <span className="badge badge-same">
                    <Icon name="check" /> {t('sync.tokens.active')}
                  </span>
                )}
              </td>
              <td>
                {!tok.revokedAt && (
                  <button type="button" className="btn btn-small btn-danger" disabled={busyId === tok.id} aria-label={t('sync.tokens.revokeAria', { name: tok.name })} onClick={() => onRevoke(tok)}>
                    {t('sync.tokens.revoke')}
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Shown once after create: the token, the helper command line and a short how-to. */
function TokenCreatedDialog({ token, onClose }: { token: UploadTokenCreated; onClose: () => void }) {
  const { t } = useI18n();
  const [projectPath, setProjectPath] = useState('C:\\...\\Projekt.ap20');
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://technician.example.com';
  const cmd = buildHelperCommand({ projectPath, apiUrl: origin, machineId: token.machineId, token: token.token });
  return (
    <Modal
      title={t('sync.tokens.onceTitle', { name: token.name })}
      onClose={onClose}
      footer={
        <button type="button" className="btn btn-primary" onClick={onClose}>
          {t('sync.tokens.done')}
        </button>
      }
    >
      <p className="notice notice-warn small" role="note">
        <Icon name="shield" /> {t('sync.tokens.once')}
      </p>
      <div className="row wrap">
        <input className="mono token-field" readOnly value={token.token} aria-label={t('sync.tokens.copy')} onFocus={(e) => e.currentTarget.select()} />
        <CopyButton text={token.token} label={t('sync.tokens.copy')} visibleLabel={t('sync.tokens.copy')} />
      </div>
      <label className="field">
        <span>{t('sync.tokens.projectPath')}</span>
        <input className="mono" value={projectPath} onChange={(e) => setProjectPath(e.target.value)} spellCheck={false} autoComplete="off" />
      </label>
      <div className="field">
        <span className="field-label" id="helper-cmd-l">
          {t('sync.tokens.cmd')}
        </span>
        <pre className="mono small token-run" aria-labelledby="helper-cmd-l">
          {cmd}
        </pre>
        <div>
          <CopyButton text={cmd} label={t('sync.tokens.copyCmd')} visibleLabel={t('sync.tokens.copyCmd')} />
        </div>
      </div>
      <section aria-labelledby="helper-how-h">
        <h3 id="helper-how-h" className="h3">
          {t('sync.tokens.howTitle')}
        </h3>
        <ol className="small helper-how">
          <li>{t('sync.tokens.how1')}</li>
          <li>{t('sync.tokens.how2')}</li>
          <li>{t('sync.tokens.how3')}</li>
          <li>{t('sync.tokens.how4')}</li>
          <li>{t('sync.tokens.how5')}</li>
        </ol>
        <p className="small muted">{t('sync.tokens.readme')}</p>
        <p className="small muted">{t('sync.tokens.storeNote')}</p>
      </section>
    </Modal>
  );
}
