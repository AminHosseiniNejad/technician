/**
 * The customer's logo where the product logo was (login page, top bar). Without a customer logo the product logo
 * shows; a company name without a logo is shown as text. The product name stays beside it, smaller, so users still
 * know which application they are in.
 */
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { useT } from '../i18n';
import './branding.css';

export const brandingKey = ['branding'] as const;

export function useBranding() {
  return useQuery({ queryKey: brandingKey, queryFn: () => api.getBranding(), staleTime: 5 * 60_000, retry: 1 });
}

export function Brand({ place }: { place: 'topbar' | 'login' }) {
  const t = useT();
  const b = useBranding().data;
  const product = t('app.name');
  if (!b?.logoUrl && !b?.companyName) {
    const size = place === 'login' ? 36 : 28;
    return (
      <span className="brand-inner">
        <img src="/icons/icon.svg" alt="" width={size} height={size} />
        <span>{product}</span>
      </span>
    );
  }
  return (
    <span className={`brand-inner brand-customer brand-${place}`}>
      {b.logoUrl ? (
        <img className="brand-logo" src={b.logoUrl} alt={b.companyName ?? ''} />
      ) : (
        <span className="brand-company">{b.companyName}</span>
      )}
      <span className="brand-product">{product}</span>
    </span>
  );
}
