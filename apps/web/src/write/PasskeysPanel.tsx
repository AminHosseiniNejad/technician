/**
 * v0.12 Settings: the user's passkeys / security keys for writing values. Adding one needs the password; removing
 * one needs the password and a key (a stolen session can neither add nor strip keys).
 */
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { startRegistration, type PublicKeyCredentialCreationOptionsJSON } from '@simplewebauthn/browser';
import type { Passkey } from '@technician/api-contract';
import { api, isMock } from '../api/client';
import { useUser } from '../auth/AuthContext';
import { useI18n } from '../i18n';
import { ErrorBox, Icon, Loading } from '../util/Status';
import { StepUpDialog } from './StepUpDialog';

export function PasskeysPanel() {
  const { t, locale } = useI18n();
  const user = useUser();
  const qc = useQueryClient();
  const keys = useQuery({ queryKey: ['passkeys'], queryFn: () => api.listPasskeys() });
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [removing, setRemoving] = useState<Passkey | null>(null);
  const add = useMutation({
    mutationFn: async () => {
      const optionsJSON = (await api.passkeyOptions()) as PublicKeyCredentialCreationOptionsJSON;
      const response = await startRegistration({ optionsJSON });
      return api.addPasskey(name.trim() || t('write.keyDefaultName'), password, response);
    },
    onSuccess: () => {
      setName('');
      qc.invalidateQueries({ queryKey: ['passkeys'] });
    },
    onSettled: () => setPassword(''),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    add.mutate();
  };
  if (isMock) return null;
  const date = (s: string) => new Date(s).toLocaleString(locale === 'sv' ? 'sv-SE' : 'en-GB');

  return (
    <section className="panel">
      <h2>{t('write.keys.title')}</h2>
      <p className="muted small">{t('write.keys.intro')}</p>
      {keys.isPending && <Loading />}
      {keys.isError && <ErrorBox error={keys.error} onRetry={() => keys.refetch()} />}
      {keys.data && (
        <ul className="plain-list">
          {keys.data.length === 0 && <li className="muted">{t('write.keys.none')}</li>}
          {keys.data.map((k) => (
            <li key={k.id} className="row-between">
              <span>
                <Icon name="lock" /> <strong>{k.name}</strong>{' '}
                <span className="muted small">
                  {t('write.keys.added', { at: date(k.createdAt) })}
                  {k.lastUsedAt ? ` · ${t('write.keys.used', { at: date(k.lastUsedAt) })}` : ''}
                </span>
              </span>
              <button type="button" className="btn btn-ghost" onClick={() => setRemoving(k)}>
                {t('write.keys.remove')}
              </button>
            </li>
          ))}
        </ul>
      )}
      {/* single sign-on users get a clear 409 from the server: writing needs a local user with a password */}
      <form className="form narrow-form" onSubmit={submit}>
          <input type="text" autoComplete="username" value={user?.username ?? ''} readOnly hidden />
          <label className="field">
            <span>{t('write.keys.name')}</span>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder={t('write.keyDefaultName')} />
          </label>
          <label className="field">
            <span>{t('write.password')}</span>
            <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </label>
          {add.isError && <ErrorBox error={add.error} />}
          <div>
            <button className="btn" disabled={!password || add.isPending}>
              {t('write.keys.add')}
            </button>
          </div>
      </form>
      {removing && (
        <StepUpDialog
          title={t('write.keys.removeTitle', { name: removing.name })}
          summary={<p>{t('write.keys.removeIntro')}</p>}
          action={{ kind: 'settings', machineId: `passkey:${removing.id}` }}
          confirmLabel={t('write.keys.remove')}
          danger
          onProven={async (stepUp) => {
            await api.removePasskey(removing.id, stepUp);
            await qc.invalidateQueries({ queryKey: ['passkeys'] });
          }}
          onClose={() => setRemoving(null)}
        />
      )}
    </section>
  );
}
