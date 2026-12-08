import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, isApiError, isMock } from '../api/client';
import { qk } from '../api/hooks';
import { LanguageSwitch, useT } from '../i18n';

/** Only same-app paths are accepted as "next" (no open redirect). */
function safeNext(next: string | null): string {
  return next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/login') ? next : '/';
}

export function LoginPage() {
  const t = useT();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const user = await api.login({ username, password });
      qc.setQueryData(qk.me, user);
      navigate(safeNext(params.get('next')), { replace: true });
    } catch (err) {
      setError(isApiError(err, 401) ? t('login.failed') : err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="login-page" id="main">
      <div className="login-card">
        <div className="login-head">
          <h1>
            <img src="/icons/icon.svg" alt="" width="36" height="36" /> {t('app.name')}
          </h1>
          <LanguageSwitch />
        </div>
        <form onSubmit={submit} className="form">
          <h2>{t('login.title')}</h2>
          <label className="field">
            <span>{t('login.username')}</span>
            <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" required autoFocus />
          </label>
          <label className="field">
            <span>{t('login.password')}</span>
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
          </label>
          {error && (
            <p className="notice notice-error" role="alert">
              {error}
            </p>
          )}
          <button className="btn btn-primary btn-block" disabled={busy}>
            {t('login.submit')}
          </button>
          {isMock && <p className="muted small">{t('login.demoHint')}</p>}
        </form>
      </div>
    </main>
  );
}
