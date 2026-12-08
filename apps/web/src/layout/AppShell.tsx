import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { isMock } from '../api/client';
import { useLogout, useUser } from '../auth/AuthContext';
import { LanguageSwitch, useT } from '../i18n';
import { OfflineBanner } from './OfflineBanner';

export function AppShell() {
  const t = useT();
  const user = useUser();
  const logout = useLogout();
  const navigate = useNavigate();
  return (
    <div className="shell">
      <a className="skip-link" href="#main">
        {t('app.skip')}
      </a>
      <header className="topbar">
        <Link to="/" className="brand">
          <img src="/icons/icon.svg" alt="" width="28" height="28" />
          <span>{t('app.name')}</span>
        </Link>
        <nav aria-label={t('nav.machines')}>
          <NavLink to="/" end className="topnav-link">
            {t('nav.machines')}
          </NavLink>
        </nav>
        <div className="topbar-right">
          <LanguageSwitch />
          {user && (
            <span className="user-chip" title={user.username}>
              {user.displayName}
              <span className="muted small"> · {t(user.role === 'admin' ? 'nav.role.admin' : 'nav.role.technician')}</span>
            </span>
          )}
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => logout.mutate(undefined, { onSettled: () => navigate('/login', { replace: true }) })}
          >
            {t('nav.logout')}
          </button>
        </div>
      </header>
      {isMock && <div className="demo-banner">{t('app.demo')}</div>}
      <OfflineBanner />
      <main id="main" className="main">
        <Outlet />
      </main>
    </div>
  );
}
