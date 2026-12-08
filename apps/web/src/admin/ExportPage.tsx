import { useState } from 'react';
import { api, isMock } from '../api/client';
import { useT } from '../i18n';
import { Icon } from '../util/Status';

/** "Exportera all data": downloads GET /api/export (zip). The browser streams it to disk. */
export function ExportPage() {
  const t = useT();
  const [started, setStarted] = useState(false);
  const download = () => {
    const a = document.createElement('a');
    a.href = api.exportUrl();
    const day = new Date().toISOString().slice(0, 10);
    a.download = isMock ? `technician-export-demo-${day}.json` : `technician-export-${day}.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setStarted(true);
  };
  return (
    <div className="page">
      <h1>{t('export.title')}</h1>
      <div className="panel">
        <p>{t('export.intro')}</p>
        <p className="notice notice-warn small">
          <Icon name="warn" /> {t('export.note')}
        </p>
        <button type="button" className="btn btn-primary btn-big" onClick={download}>
          <Icon name="download" /> {t('export.download')}
        </button>
        {started && (
          <p className="notice notice-ok small" role="status">
            {t('export.started')}
          </p>
        )}
      </div>
    </div>
  );
}
