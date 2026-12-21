import { useEffect, useRef } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { isMock } from '../api/client';
import { useLogout, useUser } from '../auth/AuthContext';
import { LanguageSwitch, useT } from '../i18n';
import { EntryFormProvider } from '../logbook/EntryForm';
import { SyncBanner, SyncBridge } from '../logbook/SyncBanner';
import { Icon } from '../util/Status';
import { OfflineBanner } from './OfflineBanner';
import { LicenceBanner } from '../admin/LicencePage';
import { Brand } from '../branding/Brand';
import { useAssistantStatus } from '../assistant/AssistantPage';

export function AppShell() {
  const t = useT();
  const user = useUser();
  const logout = useLogout();
  const navigate = useNavigate();
  const loc = useLocation();
  const menuRef = useRef<HTMLDetailsElement>(null);
  const admin = user?.role === 'admin';
  const ai = useAssistantStatus();

  // Close the menu after navigating and on outside taps.
  useEffect(() => {
    if (menuRef.current) menuRef.current.open = false;
  }, [loc.pathname]);
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const m = menuRef.current;
      if (m?.open && !m.contains(e.target as Node)) m.open = false;
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, []);

  return (
    <EntryFormProvider>
      <SyncBridge />
      <div className="shell">
        <a className="skip-link" href="#main">
          {t('app.skip')}
        </a>
        <header className="topbar">
          <Link to="/" className="brand" aria-label={t('app.name')}>
            <Brand place="topbar" />
          </Link>
          <nav aria-label={t('nav.main')} className="topnav">
            <NavLink to="/" end className="topnav-link">
              {t('nav.machines')}
            </NavLink>
            <NavLink to="/shift" className="topnav-link">
              {t('nav.shift')}
            </NavLink>
            <NavLink to="/lifecycle" className="topnav-link">
              {t('nav.lifecycle')}
            </NavLink>
            {ai.data?.enabled && (
              <NavLink to="/assistant" className="topnav-link">
                {t('nav.assistant')}
              </NavLink>
            )}
          </nav>
          <div className="topbar-right">
            <LanguageSwitch />
            <details className="menu" ref={menuRef}>
              <summary className="btn btn-ghost menu-button" aria-label={t('nav.menu')}>
                <Icon name="user" />
                {user && (
                  <span className="user-chip" title={user.username}>
                    {user.displayName}
                    <span className="muted small"> · {t(user.role === 'admin' ? 'nav.role.admin' : user.role === 'viewer' ? 'nav.role.viewer' : 'nav.role.technician')}</span>
                  </span>
                )}
                <Icon name="chevron" />
              </summary>
              <div className="menu-list">
                <Link to="/settings" className="menu-item">
                  {t('nav.settings')}
                </Link>
                {admin && (
                  <>
                    <Link to="/admin/users" className="menu-item">
                      {t('nav.users')}
                    </Link>
                    <Link to="/admin/audit" className="menu-item">
                      {t('nav.audit')}
                    </Link>
                    <Link to="/admin/lifecycle" className="menu-item">
                      {t('nav.lifecycleData')}
                    </Link>
                    <Link to="/admin/export" className="menu-item">
                      {t('nav.export')}
                    </Link>
                    <Link to="/admin/branding" className="menu-item">
                      {t('nav.branding')}
                    </Link>
                    <Link to="/admin/licence" className="menu-item">
                      {t('nav.licence')}
                    </Link>
                    <Link to="/admin/assistant" className="menu-item">
                      {t('nav.assistantAdmin')}
                    </Link>
                  </>
                )}
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => logout.mutate(undefined, { onSettled: () => navigate('/login', { replace: true }) })}
                >
                  {t('nav.logout')}
                </button>
              </div>
            </details>
          </div>
        </header>
        {isMock && <div className="demo-banner">{t('app.demo')}</div>}
        <OfflineBanner />
        <LicenceBanner />
        <SyncBanner />
        <main id="main" className="main">
          <Outlet />
        </main>
      </div>
    </EntryFormProvider>
  );
}
