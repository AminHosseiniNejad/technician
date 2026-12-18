/**
 * v0.12 step-up for one write action: the user's password, then a passkey / security key with user verification
 * (PIN or biometrics) over a challenge the server issued for exactly this action. Nothing is remembered: the next
 * action asks again.
 */
import { useState, type FormEvent, type ReactNode } from 'react';
import { startAuthentication, type PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import type { StepUp, WriteAction } from '@technician/api-contract';
import { api } from '../api/client';
import { useUser } from '../auth/AuthContext';
import { useT } from '../i18n';
import { Modal } from '../machines/BulkDialogs';
import { ErrorBox, Icon } from '../util/Status';

/** Ask the server for a challenge bound to `action`, then let the browser sign it with a passkey. */
export async function proveAction(action: WriteAction, password: string): Promise<StepUp> {
  const optionsJSON = (await api.writeChallenge(action)) as PublicKeyCredentialRequestOptionsJSON;
  const assertion = await startAuthentication({ optionsJSON });
  return { password, assertion };
}

export function StepUpDialog({
  title,
  summary,
  action,
  confirmLabel,
  danger,
  onProven,
  onClose,
}: {
  title: string;
  /** What exactly is being approved (shown above the password field). */
  summary: ReactNode;
  action: WriteAction;
  confirmLabel: string;
  danger?: boolean;
  /** Runs the action with the proof; its error is shown in the dialog. */
  onProven: (stepUp: StepUp) => Promise<unknown>;
  onClose: () => void;
}) {
  const t = useT();
  const user = useUser();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState<'key' | 'send' | null>(null);
  const [error, setError] = useState<unknown>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      setBusy('key');
      const proof = await proveAction(action, password);
      setBusy('send');
      await onProven(proof);
      onClose();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
      setPassword('');
    }
  };

  return (
    <Modal title={title} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <div className="write-summary">{summary}</div>
        <input type="text" autoComplete="username" value={user?.username ?? ''} readOnly hidden />
        <label className="field">
          <span>{t('write.password')}</span>
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required autoFocus />
        </label>
        <p className="muted small">
          <Icon name="lock" /> {t('write.stepUpHint')}
        </p>
        {busy === 'key' && (
          <p className="notice notice-info" role="status">
            {t('write.touchKey')}
          </p>
        )}
        {error != null && <ErrorBox error={error} />}
        <div className="row-actions">
          <button type="button" className="btn" onClick={onClose}>
            {t('write.cancel')}
          </button>
          <button className={danger ? 'btn btn-danger' : 'btn btn-primary'} disabled={!password || busy !== null}>
            {confirmLabel}
          </button>
        </div>
      </form>
    </Modal>
  );
}
