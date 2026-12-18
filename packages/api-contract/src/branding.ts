/**
 * Customer branding (v0.8): the company that runs this installation shows its own logo and name on the login page
 * and in the app's top bar. One installation serves one customer company (deploy/compose.yaml), so branding is a
 * per-installation setting kept by an admin. Public (no login): the login page needs it.
 *
 *   GET    /api/public/branding          -> Branding
 *   GET    /api/public/branding/logo     -> the image (ETag; ?h=<hash> in logoUrl busts caches)
 *   PUT    /api/admin/branding           admin, multipart: companyName (text), logo (file, optional) -> Branding
 *   DELETE /api/admin/branding/logo      admin -> Branding (company name kept)
 */
export interface Branding {
  /** Shown next to or instead of the logo, and as the logo's alt text. */
  companyName?: string;
  /** Present when a logo is stored. */
  logoUrl?: string;
  logoWidth?: number;
  logoHeight?: number;
  updatedAt?: string;
}

/** Logos: PNG, JPEG, SVG, WebP or GIF up to this size. */
export const BRANDING_MAX_LOGO_BYTES = 1024 * 1024;
export const BRANDING_LOGO_TYPES = ['image/png', 'image/jpeg', 'image/svg+xml', 'image/webp', 'image/gif'] as const;
export const BRANDING_MAX_NAME = 120;
