/** Starts a download (or opens the file) for an API or blob URL without leaving the page. */
export function downloadUrl(url: string, fileName?: string): void {
  if (!url) return;
  const a = document.createElement('a');
  a.href = url;
  if (fileName) a.download = fileName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** Opens a URL in a new tab (label sheet, SBOM view). */
export function openUrl(url: string): void {
  if (url) window.open(url, '_blank', 'noopener');
}

export const today = () => new Date().toISOString().slice(0, 10);
