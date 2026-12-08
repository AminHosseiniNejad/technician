import type { ReactNode } from 'react';
import { useT } from '../i18n';
import { isApiError } from '../api/client';

export function Loading({ label }: { label?: string }) {
  const t = useT();
  return (
    <p className="muted loading" role="status">
      {label ?? t('app.loading')}
    </p>
  );
}

export function ErrorBox({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const t = useT();
  const msg = isApiError(error, 404) ? t('app.notFound') : error instanceof Error ? error.message : String(error);
  return (
    <div className="notice notice-error" role="alert">
      <strong>{t('app.error')}</strong>: {msg}
      {onRetry && (
        <button type="button" className="btn btn-small" onClick={onRetry}>
          {t('app.retry')}
        </button>
      )}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}

/** Small inline icons (no icon font, no emoji). */
export type IconName =
  | 'lock'
  | 'warn'
  | 'link'
  | 'chevron'
  | 'search'
  | 'close'
  | 'print'
  | 'doc'
  | 'external'
  | 'book'
  | 'plus'
  | 'camera'
  | 'check'
  | 'sync'
  | 'clock'
  | 'user'
  | 'download'
  | 'shield'
  | 'stop'
  | 'help'
  | 'copy'
  | 'upload'
  | 'cross'
  | 'minus';

export function Icon({ name, label }: { name: IconName; label?: string }) {
  const common = { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  const a11y = label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true as const };
  switch (name) {
    case 'lock':
      return (
        <svg {...common} {...a11y} className="icon">
          <rect x="5" y="11" width="14" height="10" rx="2" />
          <path d="M8 11V7a4 4 0 0 1 8 0v4" />
        </svg>
      );
    case 'warn':
      return (
        <svg {...common} {...a11y} className="icon">
          <path d="M12 3 2 21h20L12 3z" />
          <path d="M12 10v5M12 18v.5" />
        </svg>
      );
    case 'link':
      return (
        <svg {...common} {...a11y} className="icon">
          <path d="M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1" />
          <path d="M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1" />
        </svg>
      );
    case 'chevron':
      return (
        <svg {...common} {...a11y} className="icon icon-chevron">
          <path d="m9 6 6 6-6 6" />
        </svg>
      );
    case 'search':
      return (
        <svg {...common} {...a11y} className="icon">
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-4-4" />
        </svg>
      );
    case 'close':
      return (
        <svg {...common} {...a11y} className="icon">
          <path d="M6 6l12 12M18 6 6 18" />
        </svg>
      );
    case 'print':
      return (
        <svg {...common} {...a11y} className="icon">
          <path d="M6 9V3h12v6M6 18H4v-7h16v7h-2M8 14h8v7H8z" />
        </svg>
      );
    case 'doc':
      return (
        <svg {...common} {...a11y} className="icon">
          <path d="M6 2h9l5 5v15H6z" />
          <path d="M14 2v6h6" />
        </svg>
      );
    case 'external':
      return (
        <svg {...common} {...a11y} className="icon">
          <path d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6" />
        </svg>
      );
    case 'book':
      return (
        <svg {...common} {...a11y} className="icon">
          <path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z" />
          <path d="M5 17a3 3 0 0 1 3-3h11M9 8h6" />
        </svg>
      );
    case 'plus':
      return (
        <svg {...common} {...a11y} className="icon">
          <path d="M12 5v14M5 12h14" />
        </svg>
      );
    case 'camera':
      return (
        <svg {...common} {...a11y} className="icon">
          <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
          <circle cx="12" cy="13" r="3.5" />
        </svg>
      );
    case 'check':
      return (
        <svg {...common} {...a11y} className="icon">
          <path d="m5 12 5 5 9-10" />
        </svg>
      );
    case 'sync':
      return (
        <svg {...common} {...a11y} className="icon">
          <path d="M20 11a8 8 0 0 0-14-4.5L4 8M4 4v4h4M4 13a8 8 0 0 0 14 4.5l2-1.5M20 20v-4h-4" />
        </svg>
      );
    case 'clock':
      return (
        <svg {...common} {...a11y} className="icon">
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 7v5l3 2" />
        </svg>
      );
    case 'user':
      return (
        <svg {...common} {...a11y} className="icon">
          <circle cx="12" cy="8" r="4" />
          <path d="M4 21a8 8 0 0 1 16 0" />
        </svg>
      );
    case 'shield':
      return (
        <svg {...common} {...a11y} className="icon">
          <path d="M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6z" />
          <path d="m9 12 2 2 4-4" />
        </svg>
      );
    case 'stop':
      return (
        <svg {...common} {...a11y} className="icon">
          <path d="M8 3h8l5 5v8l-5 5H8l-5-5V8z" />
          <path d="M8 12h8" />
        </svg>
      );
    case 'help':
      return (
        <svg {...common} {...a11y} className="icon">
          <circle cx="12" cy="12" r="8.5" />
          <path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5V14M12 17v.5" />
        </svg>
      );
    case 'copy':
      return (
        <svg {...common} {...a11y} className="icon">
          <rect x="8" y="8" width="12" height="12" rx="2" />
          <path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" />
        </svg>
      );
    case 'upload':
      return (
        <svg {...common} {...a11y} className="icon">
          <path d="M12 20V9M7 14l5-5 5 5M5 4h14" />
        </svg>
      );
    case 'cross':
      return (
        <svg {...common} {...a11y} className="icon">
          <circle cx="12" cy="12" r="8.5" />
          <path d="m9 9 6 6M15 9l-6 6" />
        </svg>
      );
    case 'minus':
      return (
        <svg {...common} {...a11y} className="icon">
          <circle cx="12" cy="12" r="8.5" />
          <path d="M8 12h8" />
        </svg>
      );
    case 'download':
      return (
        <svg {...common} {...a11y} className="icon">
          <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />
        </svg>
      );
  }
}
