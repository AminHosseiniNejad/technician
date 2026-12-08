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

/** QR path data for `url`, placed at (x, y) with the given size (mm, including a 4-module quiet zone). */
function qrPath(url: string, x0: number, y0: number, size: number): string {
  const qr = QRCode.create(url, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size;
  const quiet = 4;
  const cell = size / (n + quiet * 2);
  let d = '';
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if (qr.modules.get(y, x)) d += `M${((x + quiet) * cell + x0).toFixed(3)} ${((y + quiet) * cell + y0).toFixed(3)}h${cell.toFixed(3)}v${cell.toFixed(3)}h-${cell.toFixed(3)}z`;
    }
  }
  return d;
}

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export interface SheetLabel {
  url: string;
  title: string;
  detail: string;
}

/**
 * A4 sheet of 50 x 60 mm labels, 3 columns x 4 rows per page; more labels make the SVG taller
 * (one A4 height per page). Each QR sits in a printed frame with a small "i" (information) mark
 * in the corner, after the framed-identification idea of IEC 61406-1 (standard not yet checked).
 * The URL is printed under the name so the label can be read without a phone.
 */
export function labelSheetSvg(labels: SheetLabel[]): string {
  const W = 210;
  const H = 297;
  const cols = 3;
  const rows = 4;
  const lw = 50;
  const lh = 60;
  const mx = (W - cols * lw) / 2;
  const my = (H - rows * lh) / 2;
  const pages = Math.max(1, Math.ceil(labels.length / (cols * rows)));
  const font = 'font-family="Arial, Helvetica, sans-serif"';
  const parts: string[] = [];
  labels.forEach((l, i) => {
    const page = Math.floor(i / (cols * rows));
    const k = i % (cols * rows);
    const x = mx + (k % cols) * lw;
    const y = page * H + my + Math.floor(k / cols) * lh;
    // Frame around the QR (6..44 mm) with the "i" mark at its top right corner.
    parts.push(`<g transform="translate(${x.toFixed(2)} ${y.toFixed(2)})">
  <rect x="0.25" y="0.25" width="49.5" height="59.5" fill="#fff" stroke="#bbb" stroke-width="0.2" stroke-dasharray="1 1"/>
  <rect x="5" y="1.5" width="40" height="40" fill="none" stroke="#000" stroke-width="0.6" rx="1.5"/>
  <path d="${qrPath(l.url, 6.5, 3, 37)}" fill="#000"/>
  <rect x="41" y="0.3" width="5.4" height="5.4" rx="1" fill="#000"/>
  <text x="43.7" y="4.6" text-anchor="middle" ${font} font-size="4.4" font-weight="bold" font-style="italic" fill="#fff">i</text>
  <text x="25" y="47" text-anchor="middle" ${font} font-size="3.6" font-weight="bold">${esc(cut(l.title, 28))}</text>
  <text x="25" y="51.5" text-anchor="middle" ${font} font-size="2.6">${esc(cut(l.detail, 40))}</text>
  <text x="25" y="56" text-anchor="middle" ${font} font-size="1.9">${esc(l.url)}</text>
</g>`);
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}mm" height="${pages * H}mm" viewBox="0 0 ${W} ${pages * H}" role="img" aria-label="Machine labels">
<rect width="${W}" height="${pages * H}" fill="#fff"/>
${parts.join('\n')}
</svg>`;
}
