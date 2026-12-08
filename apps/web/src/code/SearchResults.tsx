import { Link } from 'react-router-dom';
import type { SearchHit } from '@technician/api-contract';
import { useSearch } from '../api/hooks';
import { useT, type MessageKey } from '../i18n';
import { Empty, ErrorBox, Loading } from '../util/Status';
import { useCode } from './CodeContext';

const GROUPS: { type: SearchHit['type']; label: MessageKey }[] = [
  { type: 'block', label: 'code.hit.block' },
  { type: 'tag', label: 'code.hit.tag' },
  { type: 'code', label: 'code.hit.code' },
  { type: 'hardware', label: 'code.hit.hardware' },
  { type: 'alarm', label: 'code.hit.alarm' },
];

export function SearchResults({ q }: { q: string }) {
  const t = useT();
  const { versionId, machineId, blockHref, openKey } = useCode();
  const hits = useSearch(versionId, q);
  if (hits.isPending) return <Loading />;
  if (hits.isError) return <ErrorBox error={hits.error} />;
  if (hits.data.length === 0) return <Empty>{t('code.noHits')}</Empty>;
  return (
    <div className="search-results" aria-label={t('code.searchResults')}>
      {GROUPS.map((g) => {
        const list = hits.data.filter((h) => h.type === g.type);
        if (!list.length) return null;
        return (
          <section key={g.type}>
            <h3 className="side-heading">
              {t(g.label)} <span className="muted small">{list.length}</span>
            </h3>
            <ul className="hit-list">
              {list.map((h, i) => (
                <li key={i}>
                  <HitItem hit={h} machineId={machineId} versionId={versionId} blockHref={blockHref} openKey={openKey} />
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function HitItem({
  hit,
  machineId,
  versionId,
  blockHref,
  openKey,
}: {
  hit: SearchHit;
  machineId: string;
  versionId: string;
  blockHref: ReturnType<typeof useCode>['blockHref'];
  openKey: ReturnType<typeof useCode>['openKey'];
}) {
  const body = (
    <>
      <span className={`hit-label${hit.type === 'code' ? ' mono' : ''}`}>{hit.label}</span>
      {hit.detail && <span className="hit-detail muted small">{hit.detail}</span>}
    </>
  );
  if (hit.xrefKey)
    return (
      <button type="button" className="hit" onClick={() => openKey(hit.xrefKey!, hit.label)}>
        {body}
      </button>
    );
  if (hit.blockId)
    return (
      <Link className="hit" to={blockHref(hit.blockId, { network: hit.network, line: hit.line })}>
        {body}
      </Link>
    );
  if (hit.type === 'hardware')
    return (
      <Link className="hit" to={`/machines/${machineId}/versions/${versionId}/hardware`}>
        {body}
      </Link>
    );
  return <div className="hit">{body}</div>;
}
