import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { qk } from '../api/hooks';
import { useUser } from '../auth/AuthContext';
import { useI18n, type Locale } from '../i18n';
import { ErrorBox, Icon } from '../util/Status';
import { getTheme, setTheme, THEMES, type Theme } from '../theme';
import { PasskeysPanel } from '../write/PasskeysPanel';

export function SettingsPage() {
  const { t, locale, setLocale } = useI18n();
  const user = useUser();
  const qc = useQueryClient();
  const saveLocale = useMutation({
    mutationFn: (l: Locale) => api.updateMe({ locale: l }),
    onSuccess: (u) => qc.setQueryData(qk.me, u),
  });
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const changePw = useMutation({
    mutationFn: () => api.updateMe({ password: next, currentPassword: current }),
    onSuccess: () => {
      setCurrent('');
      setNext('');
      setRepeat('');
    },
  });

  const [theme, setThemeState] = useState<Theme>(getTheme);
  const chooseTheme = (th: Theme) => {
    setTheme(th);
    setThemeState(th);
  };
  const chooseLocale = (l: Locale) => {
    setLocale(l);
    saveLocale.mutate(l);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (next.length < 8) return setProblem(t('settings.tooShort'));
    if (next !== repeat) return setProblem(t('settings.mismatch'));
    setProblem(null);
    changePw.mutate();
  };

  return (
    <div className="page settings-page">
      <h1>{t('settings.title')}</h1>
      {user && (
        <section className="panel">
          <h2>{t('settings.account')}</h2>
          <dl className="kv">
            <dt>{t('users.displayName')}</dt>
            <dd>{user.displayName}</dd>
            <dt>{t('users.username')}</dt>
            <dd className="mono">{user.username}</dd>
            <dt>{t('users.role')}</dt>
            <dd>{t(user.role === 'admin' ? 'nav.role.admin' : 'nav.role.technician')}</dd>
          </dl>
        </section>
      )}
      <section className="panel">
        <h2 id="lang-heading">{t('settings.language')}</h2>
        <div className="seg" role="group" aria-labelledby="lang-heading">
          {(['sv', 'en'] as const).map((l) => (
            <button key={l} type="button" className="seg-btn" aria-pressed={locale === l} lang={l} onClick={() => chooseLocale(l)}>
              {t(l === 'sv' ? 'lang.sv' : 'lang.en')}
            </button>
          ))}
        </div>
        <p className="muted small">{t('settings.languageHint')}</p>
        {saveLocale.isError && <ErrorBox error={saveLocale.error} />}
      </section>
      <section className="panel">
        <h2 id="look-heading">{t('settings.look')}</h2>
        <div className="seg" role="group" aria-labelledby="look-heading">
          {THEMES.map((th) => (
            <button key={th} type="button" className="seg-btn" aria-pressed={theme === th} onClick={() => chooseTheme(th)}>
              {t(th === 'engineering' ? 'settings.look.engineering' : 'settings.look.standard')}
            </button>
          ))}
        </div>
        <p className="muted small">{t('settings.lookHint')}</p>
      </section>
      <section className="panel">
        <h2>{t('settings.password')}</h2>
        <form className="form narrow-form" onSubmit={submit}>
          <input type="text" autoComplete="username" value={user?.username ?? ''} readOnly hidden />
          <label className="field">
            <span>{t('settings.currentPassword')}</span>
            <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
          </label>
          <label className="field">
            <span>{t('settings.newPassword')}</span>
            <input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required minLength={8} />
            <span className="muted small">{t('users.passwordHint')}</span>
          </label>
          <label className="field">
            <span>{t('settings.repeatPassword')}</span>
            <input type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} required minLength={8} />
          </label>
          {problem && (
            <p className="notice notice-error" role="alert">
              {problem}
            </p>
          )}
          {changePw.isError && <ErrorBox error={changePw.error} />}
          {changePw.isSuccess && (
            <p className="notice notice-ok" role="status">
              <Icon name="check" /> {t('settings.passwordChanged')}
            </p>
          )}
          <div>
            <button className="btn btn-primary" disabled={changePw.isPending || !current || !next || !repeat}>
              {t('settings.password')}
            </button>
          </div>
        </form>
      </section>
      <PasskeysPanel />
    </div>
  );
}
