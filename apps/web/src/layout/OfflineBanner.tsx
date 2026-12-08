import { useT } from '../i18n';
import { useOnline } from '../util/useOnline';

export function OfflineBanner() {
  const t = useT();
  const online = useOnline();
  if (online) return null;
  return (
    <div className="offline-banner" role="status">
      {t('app.offline')}
    </div>
  );
}
