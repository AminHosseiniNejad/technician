import { Link, useParams } from 'react-router-dom';
import { api } from '../api/client';
import { useMachine } from '../api/hooks';
import { useT } from '../i18n';
import { ErrorBox, Icon, Loading } from '../util/Status';

/** Print-friendly page around GET /api/machines/:id/qr.svg (50 x 60 mm label). */
export function QrPrintPage() {
  const t = useT();
  const { machineId = '' } = useParams();
  const machine = useMachine(machineId);
  if (machine.isPending) return <Loading />;
  if (machine.isError) return <ErrorBox error={machine.error} />;
  return (
    <main className="qr-page" id="main">
      <div className="qr-toolbar no-print">
        <Link to={`/machines/${machineId}`} className="btn">
          {t('app.back')}
        </Link>
        <button type="button" className="btn btn-primary" onClick={() => window.print()}>
          <Icon name="print" /> {t('qr.print')}
        </button>
      </div>
      <h1 className="no-print">
        {t('qr.title')}: {machine.data.name}
      </h1>
      <p className="no-print muted">{t('qr.hint')}</p>
      <div className="qr-label">
        <img src={api.qrSvgUrl(machineId)} alt={`QR ${machine.data.name}`} />
      </div>
    </main>
  );
}
