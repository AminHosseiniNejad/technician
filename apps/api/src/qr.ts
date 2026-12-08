import QRCode from 'qrcode';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/**
 * Printable 50 x 60 mm machine label: QR code of the public URL, machine name and
 * a detail line under it. The URL carries no token (engineering rule "QR labels").
 */
export async function qrLabelSvg(url: string, title: string, detail: string): Promise<string> {
  const qr = QRCode.create(url, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size;
  const quiet = 4;
  const size = 42; // mm, QR including quiet zone
  const cell = size / (n + quiet * 2);
  let d = '';
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if (qr.modules.get(y, x)) d += `M${((x + quiet) * cell + 4).toFixed(3)} ${((y + quiet) * cell + 2).toFixed(3)}h${cell.toFixed(3)}v${cell.toFixed(3)}h-${cell.toFixed(3)}z`;
    }
  }
  const name = title.length > 28 ? `${title.slice(0, 27)}…` : title;
  const sub = detail.length > 40 ? `${detail.slice(0, 39)}…` : detail;
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="50mm" height="60mm" viewBox="0 0 50 60" role="img" aria-label="${esc(title)}">
  <rect width="50" height="60" fill="#fff"/>
  <path d="${d}" fill="#000"/>
  <text x="25" y="50" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="4" font-weight="bold">${esc(name)}</text>
  <text x="25" y="55.5" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="2.8">${esc(sub)}</text>
</svg>`;
}
