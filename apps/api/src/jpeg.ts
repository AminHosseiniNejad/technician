/**
 * Image checks for logbook photos: detect the type from magic bytes (never trust
 * the browser's mimetype) and remove JPEG metadata (EXIF incl. GPS, XMP, ...).
 */

export type ImageType = 'image/jpeg' | 'image/png' | 'image/webp';

export function sniffImage(b: Uint8Array): ImageType | undefined {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((x, i) => b[i] === x)) return 'image/png';
  if (b.length >= 12 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') return 'image/webp';
  return undefined;
}

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));

/**
 * Remove APP1..APP15 segments (EXIF/GPS, XMP, ICC, Photoshop IRB, ...) from a JPEG.
 * APP0 (JFIF) and every other header segment are kept; the entropy-coded data
 * after Start Of Scan is copied unchanged. Throws on a malformed header.
 */
export function stripJpegMetadata(src: Uint8Array): Uint8Array {
  if (src.length < 4 || src[0] !== 0xff || src[1] !== 0xd8) throw new Error('Not a JPEG');
  const keep: Uint8Array[] = [src.subarray(0, 2)];
  let i = 2;
  while (i < src.length) {
    if (src[i] !== 0xff) throw new Error('Malformed JPEG: marker expected');
    const marker = src[i + 1];
    if (marker === undefined) throw new Error('Malformed JPEG: truncated');
    if (marker === 0xff) {
      i++; // fill byte
      continue;
    }
    // Markers without a length field: TEM, RSTn, EOI.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      keep.push(src.subarray(i, i + 2));
      i += 2;
      continue;
    }
    if (marker === 0xd9) {
      keep.push(src.subarray(i, i + 2));
      break;
    }
    if (i + 4 > src.length) throw new Error('Malformed JPEG: truncated');
    const len = (src[i + 2]! << 8) | src[i + 3]!;
    if (len < 2 || i + 2 + len > src.length) throw new Error('Malformed JPEG: bad segment length');
    if (marker === 0xda) {
      // Start Of Scan: the rest is image data (and possibly more scans); keep it as is.
      keep.push(src.subarray(i));
      break;
    }
    const isAppN = marker >= 0xe1 && marker <= 0xef;
    if (!isAppN) keep.push(src.subarray(i, i + 2 + len));
    i += 2 + len;
  }
  const out = new Uint8Array(keep.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of keep) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
