import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, isApiError, isMock } from '../api/client';
import { qk } from '../api/hooks';
import { LanguageSwitch, useT } from '../i18n';
import { Brand } from '../branding/Brand';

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
  const [error, setError] = useState<string | null>(params.get('sso_error'));
  const [busy, setBusy] = useState(false);
  const methods = useQuery({ queryKey: ['auth-methods'], queryFn: () => api.authMethods(), staleTime: 5 * 60_000, retry: false });
  const sso = methods.data?.sso;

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
            <Brand place="login" />
          </h1>
          <LanguageSwitch />
        </div>
        <form onSubmit={submit} className="form">
          <h2>{t('login.title')}</h2>
          {sso && (
            <>
              <a className="btn btn-primary btn-block" href={`${sso.startUrl}?returnTo=${encodeURIComponent(safeNext(params.get('next')))}`}>
                {t('login.sso', { name: sso.label })}
              </a>
              <p className="login-or muted small">{t('login.orLocal')}</p>
            </>
          )}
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
          <button className={`btn ${sso ? '' : 'btn-primary '}btn-block`} disabled={busy}>
            {t('login.submit')}
          </button>
          {isMock && <p className="muted small">{t('login.demoHint')}</p>}
        </form>
      </div>
    </main>
  );
}
