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
export function Icon({ name, label }: { name: 'lock' | 'warn' | 'link' | 'chevron' | 'search' | 'close' | 'print' | 'doc' | 'external'; label?: string }) {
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
  }
}
