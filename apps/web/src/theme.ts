/**
 * Look of the app, per browser: "engineering" (default; familiar to TIA Portal users, theme-engineering.css) or
 * "standard" (styles.css alone, follows the device's light/dark setting). Stored in localStorage and set as
 * <html data-theme> before the first render.
 */
export type Theme = 'engineering' | 'standard';
export const THEMES: readonly Theme[] = ['engineering', 'standard'];
const KEY = 'technician.theme';

export function getTheme(): Theme {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'standard' || v === 'engineering' ? v : 'engineering';
  } catch {
    return 'engineering';
  }
}

export function applyTheme(theme: Theme = getTheme()): void {
  document.documentElement.dataset.theme = theme;
}

export function setTheme(theme: Theme): void {
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // private mode: the choice lasts for this page only
  }
  applyTheme(theme);
}
