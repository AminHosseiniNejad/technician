import { useSearchParams } from 'react-router-dom';
import type { BlockDiffSummary } from '@technician/api-contract';
import { useDiff } from '../api/hooks';
import { useT } from '../i18n';
import { Empty, ErrorBox, Loading } from '../util/Status';
import { BlockDiffView } from './BlockDiffView';

export function CompareView({ newer, base }: { newer: string; base: string }) {
  const t = useT();
  const diff = useDiff(newer, base);
  const [params, setParams] = useSearchParams();
  const openBlock = params.get('block') ?? undefined;
  const setBlock = (id?: string) => {
    const next = new URLSearchParams(params);
    next.set('new', newer);
    next.set('base', base);
    if (id) next.set('block', id);
    else next.delete('block');
    setParams(next);
  };
  if (diff.isPending) return <Loading />;
  if (diff.isError) return <ErrorBox error={diff.error} />;
  const rows = diff.data.filter((d) => d.status !== 'unchanged');
  if (rows.length === 0) return <Empty>{t('versions.noChanges')}</Empty>;
  return (
    <>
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
              <tr key={d.blockId} className={d.blockId === openBlock ? 'is-selected' : ''}>
                <td>
                  <span className="mono">{d.blockId}</span> {d.name}
                </td>
                <td>
                  <span className={`badge diff-${d.status}`}>{t(`versions.status.${d.status}`)}</span> <Details d={d} />
                </td>
                <td>
                  <button type="button" className="btn btn-small" onClick={() => setBlock(d.blockId === openBlock ? undefined : d.blockId)} aria-expanded={d.blockId === openBlock}>
                    {t('app.open')}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {openBlock && <BlockDiffView newer={newer} base={base} blockId={openBlock} />}
    </>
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
