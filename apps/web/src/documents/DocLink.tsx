import type { ReactNode } from 'react';
import { isMock } from '../api/client';

/**
 * Link to a document file. Over HTTP it is a plain link to the API; in mock mode the URL is
 * a blob created on click (so nothing leaks while rendering).
 */
export function DocLink({ url, children, className }: { url: () => string; children: ReactNode; className?: string }) {
  if (!isMock)
    return (
      <a href={url()} target="_blank" rel="noopener" className={className}>
        {children}
      </a>
    );
  return (
    <a
      href="#"
      className={className}
      onClick={(e) => {
        e.preventDefault();
        const u = url();
        if (u) window.open(u, '_blank', 'noopener');
      }}
    >
      {children}
    </a>
  );
}
