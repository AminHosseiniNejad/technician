import type { AccessKind, Language } from '@technician/api-contract';
import { useT } from '../i18n';
import { Icon } from '../util/Status';

export function LangBadge({ lang }: { lang: Language }) {
  return <span className={`badge badge-lang lang-${lang.toLowerCase()}`}>{lang}</span>;
}

export function SafetyBadge() {
  const t = useT();
  return (
    <span className="badge badge-safety" title={t('code.safetyNote')} aria-label={t('code.safety')}>
      F
    </span>
  );
}

export function LockBadge() {
  const t = useT();
  return (
    <span className="badge badge-lock" title={t('code.protectedNote')}>
      <Icon name="lock" label={t('code.protected')} />
    </span>
  );
}

const KIND_KEY = {
  read: 'xref.kind.read',
  write: 'xref.kind.write',
  readwrite: 'xref.kind.readwrite',
  call: 'xref.kind.call',
  open: 'xref.kind.open',
} as const;

export function AccessBadge({ kind }: { kind: AccessKind }) {
  const t = useT();
  return <span className={`badge badge-access access-${kind}`}>{t(KIND_KEY[kind])}</span>;
}

export function UnresolvedBadge({ note }: { note?: string }) {
  const t = useT();
  return (
    <span className="badge badge-unresolved">
      <Icon name="warn" /> {t('xref.unresolved')}
      {note ? ` (${note})` : ''}
    </span>
  );
}
