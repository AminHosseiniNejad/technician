import { Link } from 'react-router-dom';
import type { XrefLocation } from '@technician/api-contract';
import { useT } from '../i18n';
import { AccessBadge, LangBadge, UnresolvedBadge } from './Badges';
import { useCode } from './CodeContext';

export function LocationList({ locations, onNavigate }: { locations: XrefLocation[]; onNavigate?: () => void }) {
  const t = useT();
  const { blockHref } = useCode();
  return (
    <ul className="loc-list">
      {locations.map((l, i) => (
        <li key={i}>
          <Link
            to={blockHref(l.blockId, { network: l.network, line: l.line, part: l.line ? undefined : l.part })}
            className={`loc${l.unresolved ? ' loc-unresolved' : ''}${l.overlap ? ' loc-overlap' : ''}`}
            onClick={onNavigate}
          >
            <span className="loc-main">
              <span className="mono">{l.blockId}</span> {l.blockName} · {t('code.network', { n: l.network })}
              {l.networkTitle ? ` ${l.networkTitle}` : ''}
              {l.line ? ` · ${t('xref.line', { n: l.line })}` : ''}
            </span>
            <span className="loc-badges">
              <AccessBadge kind={l.kind} />
              <LangBadge lang={l.language} />
              {l.overlap && (
                <span className="badge badge-overlap" title={t('xref.overlapHint')}>
                  {t('xref.overlap')}
                </span>
              )}
            </span>
            <span className="loc-raw mono small">{l.raw}</span>
            {l.unresolved && <UnresolvedBadge note={l.note} />}
          </Link>
        </li>
      ))}
    </ul>
  );
}
