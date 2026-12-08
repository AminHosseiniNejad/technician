import { Link } from 'react-router-dom';
import type { EntryLink, EntryStatus, EntryType, LogbookEntry } from '@technician/api-contract';
import { api } from '../api/client';
import { DocLink } from '../documents/DocLink';
import { useT, type MessageKey } from '../i18n';
import { Icon } from '../util/Status';
import { linkBlockId, linkPath } from './links';

export const ENTRY_TYPES: EntryType[] = ['fault', 'fix', 'change', 'inspection', 'handover', 'note'];
export const typeKey = (t: EntryType) => `log.type.${t}` as MessageKey;
export const linkKindKey = (k: EntryLink['kind']) => `log.link.${k}` as MessageKey;

/** One shape per entry type, so the type never depends on colour alone. */
export function TypeIcon({ type, size = 18 }: { type: EntryType; size?: number }) {
  const common = { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true as const, className: 'icon' };
  switch (type) {
    case 'fault': // lightning bolt
      return (
        <svg {...common}>
          <path d="M13 2 4 14h7l-1 8 9-12h-7z" />
        </svg>
      );
    case 'fix': // wrench
      return (
        <svg {...common}>
          <path d="M14.5 6.5a4 4 0 0 0 5 5l-9 9a2.1 2.1 0 0 1-3-3l9-9a4 4 0 0 0-2-2zM18 3l-3 3 3 3 3-3" />
        </svg>
      );
    case 'change': // two arrows
      return (
        <svg {...common}>
          <path d="M4 8h13l-3-3M20 16H7l3 3" />
        </svg>
      );
    case 'inspection': // clipboard with check
      return (
        <svg {...common}>
          <path d="M9 4h6v3H9zM7 5H5v16h14V5h-2" />
          <path d="m9 14 2 2 4-4" />
        </svg>
      );
    case 'handover': // hand-over arrows between two people
      return (
        <svg {...common}>
          <circle cx="6" cy="6" r="2.5" />
          <circle cx="18" cy="6" r="2.5" />
          <path d="M3 20v-4a3 3 0 0 1 6 0M15 20v-4a3 3 0 0 1 6 0M9 12h6m-2-2 2 2-2 2" />
        </svg>
      );
    case 'note': // note sheet
      return (
        <svg {...common}>
          <path d="M5 3h14v12l-6 6H5z" />
          <path d="M13 21v-6h6M8 8h8M8 12h5" />
        </svg>
      );
  }
}

export function TypeBadge({ type }: { type: EntryType }) {
  const t = useT();
  return (
    <span className={`badge type-badge type-${type}`}>
      <TypeIcon type={type} size={15} /> {t(typeKey(type))}
    </span>
  );
}

export function StatusBadge({ status }: { status: EntryStatus }) {
  const t = useT();
  return (
    <span className={`badge status-${status}`}>
      {status === 'open' ? <span className="status-dot" aria-hidden="true" /> : <Icon name="check" />}
      {t(status === 'open' ? 'log.status.open' : 'log.status.closed')}
    </span>
  );
}

export function SafetyFlag() {
  const t = useT();
  return (
    <span className="badge badge-safety-flag">
      <Icon name="warn" /> {t('log.safety')}
    </span>
  );
}

/**
 * A link chip. Opens the linked place: the code tab at the version the technician was
 * looking at (or the latest), with a "changed since" warning when the block changed later.
 */
export function LinkChip({
  link,
  entry,
  latestVersionId,
  onNavigate,
}: {
  link: EntryLink;
  entry: Pick<LogbookEntry, 'machineId' | 'versionId' | 'changedSince'>;
  latestVersionId?: string;
  onNavigate?: () => void;
}) {
  const t = useT();
  const blockId = linkBlockId(link);
  const changed = !!blockId && entry.changedSince.includes(blockId);
  const vid = link.versionId ?? entry.versionId ?? latestVersionId;
  const to = linkPath(link, entry.machineId, vid);
  const current = changed && latestVersionId ? linkPath({ ...link, versionId: latestVersionId }, entry.machineId, latestVersionId) : undefined;
  const content = (
    <>
      <span className="chip-kind">{t(linkKindKey(link.kind))}</span>
      <span className="chip-label">{link.label}</span>
    </>
  );
  return (
    <span className={`chip-wrap${changed ? ' is-changed' : ''}`}>
      {link.kind === 'document' ? (
        <DocLink url={() => api.documentFileUrl(link.ref)} className="chip">
          <Icon name="doc" /> {content}
        </DocLink>
      ) : to ? (
        <Link className="chip" to={to} onClick={onNavigate}>
          {content}
        </Link>
      ) : (
        <span className="chip chip-static">{content}</span>
      )}
      {changed && (
        <span className="chip-changed">
          <Icon name="warn" /> {t('log.changedSince')}
          {current && (
            <Link to={current} onClick={onNavigate}>
              {t('log.showCurrent')}
            </Link>
          )}
        </span>
      )}
    </span>
  );
}
