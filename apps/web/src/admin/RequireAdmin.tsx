import type { ReactNode } from 'react';
import { useIsAdmin } from '../auth/AuthContext';
import { useT } from '../i18n';

export function RequireAdmin({ children }: { children: ReactNode }) {
  const t = useT();
  if (!useIsAdmin())
    return (
      <div className="page">
        <p className="notice notice-info">{t('app.adminOnly')}</p>
      </div>
    );
  return <>{children}</>;
}
