import type { BlockDiffSummary } from '@technician/api-contract';
import { useDiff } from '../api/hooks';
import { useT } from '../i18n';
import { Empty, ErrorBox, Loading } from '../util/Status';
import { openBlockDiffWindow } from './BlockDiffPage';

/** Blocks that differ between two versions; "Open" shows one block's differences in its own window. */
export function CompareView({ machineId, newer, base }: { machineId: string; newer: string; base: string }) {
  const t = useT();
  const diff = useDiff(newer, base);
  if (diff.isPending) return <Loading />;
  if (diff.isError) return <ErrorBox error={diff.error} />;
  const rows = diff.data.filter((d) => d.status !== 'unchanged');
  if (rows.length === 0) return <Empty>{t('versions.noChanges')}</Empty>;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th scope="col">Block</th>
            <th scope="col">Status</th>
            <th scope="col" />
          </tr>
        </thead>
        <tbody>
          {rows.map((d) => (
            <tr key={d.blockId}>
              <td>
                <span className="mono">{d.blockId}</span> {d.name}
              </td>
              <td>
                <span className={`badge diff-${d.status}`}>{t(`versions.status.${d.status}`)}</span> <Details d={d} />
              </td>
              <td>
                <button
                  type="button"
                  className="btn btn-small"
                  title={t('versions.openDiffWindow')}
                  onClick={() => openBlockDiffWindow(machineId, newer, base, d.blockId)}
                >
                  {t('app.open')}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Details({ d }: { d: BlockDiffSummary }) {
  const t = useT();
  if (d.status !== 'changed') return null;
  const parts: string[] = [];
  if (d.interfaceChanged) parts.push(t('versions.interfaceChanged'));
  if (d.networksChanged?.length) parts.push(t('versions.changedNetworks', { list: d.networksChanged.join(', ') }));
  if (d.networksAdded || d.networksRemoved) parts.push(t('versions.netAddedRemoved', { a: d.networksAdded ?? 0, r: d.networksRemoved ?? 0 }));
  return <span className="small muted">{parts.join(' · ')}</span>;
}
