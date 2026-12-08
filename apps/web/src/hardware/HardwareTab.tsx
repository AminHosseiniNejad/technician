import { useParams } from 'react-router-dom';
import type { HardwareItem, InstalledItem } from '@technician/api-contract';
import { useHardware, useMachineLifecycle } from '../api/hooks';
import { useT } from '../i18n';
import { AdvisoryChip, StatusBadge, Unconfirmed } from '../lifecycle/LifecycleUi';
import { MachineLifecycleSection } from '../lifecycle/MachineLifecycleSection';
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
  const { machineId = '', versionId = '' } = useParams();
  const hw = useHardware(versionId);
  const lc = useMachineLifecycle(machineId);
  // Lifecycle data is for the latest version only; join by hardware id when this is that version.
  const lcById = new Map<string, InstalledItem>((lc.data?.items ?? []).filter((i) => i.versionId === versionId).map((i) => [i.hardwareId, i]));
  const showLc = lcById.size > 0;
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
              {showLc && <th scope="col">{t('lc.col.status')}</th>}
              {showLc && <th scope="col">{t('lc.col.advisories')}</th>}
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
                {showLc && <LcCells t={t} item={lcById.get(h.id)} />}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <MachineLifecycleSection machineId={machineId} versionId={versionId} />
    </div>
  );
}

function LcCells({ t, item }: { t: ReturnType<typeof useT>; item?: InstalledItem }) {
  return (
    <>
      <td data-label={t('lc.col.status')}>
        {item && (
          <>
            <StatusBadge status={item.status} />
            <Unconfirmed item={item} />
            {item.record?.successor && (
              <div className="small muted">
                {t('lc.col.successor')}: {item.record.successor}
              </div>
            )}
          </>
        )}
      </td>
      <td data-label={t('lc.col.advisories')}>
        {item && item.advisories.length > 0 && (
          <ul className="chip-list">
            {item.advisories.map((a) => (
              <li key={a.id}>
                <AdvisoryChip hit={a} machineId={item.machineId} />
              </li>
            ))}
          </ul>
        )}
      </td>
    </>
  );
}
