import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { LogbookEntry } from '@technician/api-contract';
import { useI18n } from '../i18n';
import { formatDateTime } from '../util/format';
import { Icon } from '../util/Status';
import { LinkChip, SafetyFlag, StatusBadge, TypeBadge } from './entryUi';

export type ListEntry = LogbookEntry & { unsynced?: boolean };

/** One entry in a list: type, status and safety are icon + text, never colour only. */
export function EntryCard({
  entry,
  href,
  latestVersionId,
  actions,
  showLinks = true,
}: {
  entry: ListEntry;
  href: string;
  latestVersionId?: string;
  actions?: ReactNode;
  showLinks?: boolean;
}) {
  const { t, locale } = useI18n();
  const e = entry;
  return (
    <article className={`entry-card type-${e.type}${e.safety ? ' is-safety' : ''}${e.status === 'open' ? ' is-open' : ''}`}>
      <div className="entry-card-top">
        <TypeBadge type={e.type} />
        <StatusBadge status={e.status} />
        {e.safety && <SafetyFlag />}
        {e.unsynced && (
          <span className="badge badge-unsynced">
            <Icon name="sync" /> {t('log.unsynced')}
          </span>
        )}
      </div>
      <h3 className="entry-card-title">
        <Link to={href}>{e.title}</Link>
      </h3>
      <p className="entry-card-meta small muted">
        <Icon name="clock" /> {formatDateTime(e.occurredAt, locale)} · {t('log.author', { name: e.authorName })}
        {e.downtimeMinutes ? (
          <>
            {' · '}
            <strong className="downtime">
              {t('log.downtime')}: {t('log.downtimeMin', { n: e.downtimeMinutes })}
            </strong>
          </>
        ) : null}
        {e.photos.length > 0 && <> · {t('log.photosCount', { n: e.photos.length })}</>}
      </p>
      {e.body && <p className="entry-card-body">{e.body}</p>}
      {showLinks && e.links.length > 0 && (
        <ul className="chip-list" aria-label={t('log.links')}>
          {e.links.map((l) => (
            <li key={`${l.kind}:${l.ref}`}>
              <LinkChip link={l} entry={e} latestVersionId={latestVersionId} />
            </li>
          ))}
        </ul>
      )}
      {actions && <div className="entry-card-actions">{actions}</div>}
    </article>
  );
}
