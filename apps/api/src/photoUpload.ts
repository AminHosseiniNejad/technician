import type { FastifyRequest } from 'fastify';
import { badRequest, HttpError } from './errors.js';
import type { FileStore } from './fileStore.js';
import { sniffImage, stripJpegMetadata, type ImageType } from './jpeg.js';
import { readMultipart } from './upload.js';

export const MAX_PHOTO_BYTES = 15 * 1024 * 1024;
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

export interface StoredPhoto {
  sha256: string;
  fileName: string;
  contentType: ImageType;
  bytes: number;
}

/**
 * Read one photo from a multipart request ("file"), check its type from the bytes,
 * remove JPEG metadata (EXIF incl. GPS) and store it. Same rules for logbook and loop-check photos.
 */
export async function receivePhoto(req: FastifyRequest, files: FileStore): Promise<StoredPhoto> {
  const { files: uploaded } = await readMultipart(req);
  const file = uploaded.find((f) => f.fieldname === 'file') ?? uploaded[0];
  if (!file || uploaded.length !== 1) throw badRequest('Exactly one file expected');
  if (file.data.length > MAX_PHOTO_BYTES) throw new HttpError(413, 'too-large', 'Photos are limited to 15 MB');
  // The type comes from the bytes, not from what the browser claims.
  const type = sniffImage(file.data);
  if (!type) throw new HttpError(415, 'unsupported-type', 'Only JPEG, PNG or WebP images');
  let data: Uint8Array = file.data;
  if (type === 'image/jpeg') {
    try {
      data = stripJpegMetadata(file.data);
    } catch {
      throw new HttpError(415, 'unsupported-type', 'The JPEG file is damaged');
    }
  }
  const sha256 = await files.put(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
  const base = file.filename.replace(/^.*[\\/]/, '').replace(/\.[^.]*$/, '').slice(0, 150) || 'photo';
  return { sha256, fileName: `${base}.${EXT[type]}`, contentType: type, bytes: data.length };
}
