import { useParams } from 'react-router-dom';
import type { HardwareItem } from '@technician/api-contract';
import { useHardware } from '../api/hooks';
import { useT } from '../i18n';
import { Empty, ErrorBox, Loading } from '../util/Status';

function position(h: HardwareItem): string {
  const rs = [h.rack, h.slot, h.subslot].filter((x) => x !== undefined).join('.');
  return [h.station, rs].filter(Boolean).join(' / ');
}

export function ioText(h: HardwareItem): string {
  return (h.addresses ?? [])
    .map((a) => (a.length <= 1 ? `${a.area}${a.start}` : `${a.area}${a.start}…${a.start + a.length - 1}`))
    .join(', ');
}

export function HardwareTab() {
  const t = useT();
  const { versionId = '' } = useParams();
  const hw = useHardware(versionId);
  if (hw.isPending) return <Loading />;
  if (hw.isError) return <ErrorBox error={hw.error} onRetry={() => hw.refetch()} />;
  if (hw.data.length === 0) return <Empty>{t('hw.empty')}</Empty>;
  const items = [...hw.data].sort(
    (a, b) => (a.station ?? '').localeCompare(b.station ?? '') || (a.rack ?? 0) - (b.rack ?? 0) || (a.slot ?? 0) - (b.slot ?? 0) || (a.subslot ?? 0) - (b.subslot ?? 0),
  );
  return (
    <div className="page-section">
      <h2>{t('hw.title')}</h2>
      <div className="table-wrap">
        <table className="table table-cards">
          <thead>
            <tr>
              <th scope="col">{t('hw.col.position')}</th>
              <th scope="col">{t('hw.col.name')}</th>
              <th scope="col">{t('hw.col.type')}</th>
              <th scope="col">{t('hw.col.order')}</th>
              <th scope="col">{t('hw.col.firmware')}</th>
              <th scope="col">{t('hw.col.io')}</th>
              <th scope="col">{t('hw.col.network')}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((h) => (
              <tr key={h.id}>
                <td data-label={t('hw.col.position')} className="mono">
                  {position(h)}
                </td>
                <td data-label={t('hw.col.name')}>
                  {h.name}
                  {h.comment && <div className="muted small">{h.comment}</div>}
                </td>
                <td data-label={t('hw.col.type')}>
                  <span className="badge">{h.type.toUpperCase()}</span>
                </td>
                <td data-label={t('hw.col.order')} className="mono">
                  {h.orderNumber ?? ''}
                </td>
                <td data-label={t('hw.col.firmware')} className="mono">
                  {h.firmware ?? ''}
                </td>
                <td data-label={t('hw.col.io')} className="mono">
                  {ioText(h)}
                </td>
                <td data-label={t('hw.col.network')} className="mono small">
                  {h.networkAddress ?? ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
