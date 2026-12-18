/**
 * v0.14 admin (Versions tab): "Export from TIA Portal" downloads the TIA export kit for the engineering PC (the export
 * helper and a start file preset with this machine and a new upload token). The helper runs there, next to TIA
 * Portal; it only reads the project and uploads a new program version.
 */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { qk } from '../api/hooks';
import { useT } from '../i18n';
import { ErrorBox, Icon } from '../util/Status';

function saveBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function TiaExportKit({ machineId }: { machineId: string }) {
  const t = useT();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const kit = useMutation({
    mutationFn: () => api.downloadTiaExportKit(machineId),
    onSuccess: (blob) => {
      saveBlob(blob, 'Technician-TIA-export.zip');
      void qc.invalidateQueries({ queryKey: qk.uploadTokens(machineId) });
    },
  });
  if (!open) {
    return (
      <div className="row">
        <button type="button" className="btn" onClick={() => setOpen(true)}>
          <Icon name="download" /> {t('sync.kit.button')}
        </button>
      </div>
    );
  }
  return (
    <div className="panel tia-export-kit">
      <h3 className="h4">{t('sync.kit.title')}</h3>
      <p className="small">{t('sync.kit.intro')}</p>
      <p className="small muted">{t('sync.kit.needs')}</p>
      {kit.isSuccess && (
        <p className="small" role="status">
          <Icon name="check" /> {t('sync.kit.done')}
        </p>
      )}
      {kit.isError && <ErrorBox error={kit.error} />}
      <div className="row wrap">
        <button type="button" className="btn btn-primary" disabled={kit.isPending} onClick={() => kit.mutate()}>
          <Icon name="download" /> {t('sync.kit.download')}
        </button>
        <button type="button" className="btn" onClick={() => setOpen(false)}>
          {t('sync.kit.close')}
        </button>
      </div>
    </div>
  );
}
