import { unzipSync } from 'fflate';
import type { FastifyRequest } from 'fastify';
import type { InputFile } from '@technician/parser';
import { badRequest, HttpError } from './errors.js';

export interface UploadedFile {
  fieldname: string;
  filename: string;
  mimetype: string;
  data: Buffer;
}

/** Read a multipart request fully: files into memory (bounded by the multipart limits), fields as text. */
export async function readMultipart(req: FastifyRequest): Promise<{ files: UploadedFile[]; fields: Record<string, string> }> {
  if (!req.isMultipart()) throw badRequest('multipart/form-data expected');
  const files: UploadedFile[] = [];
  const fields: Record<string, string> = {};
  for await (const part of req.parts()) {
    if (part.type === 'file') {
      const data = await part.toBuffer();
      if (part.file.truncated) throw new HttpError(413, 'too-large', `${part.filename} is too large`);
      files.push({ fieldname: part.fieldname, filename: part.filename, mimetype: part.mimetype, data });
    } else {
      fields[part.fieldname] = String(part.value ?? '');
    }
  }
  return { files, fields };
}

const isZip = (f: UploadedFile) => f.data.length > 4 && f.data[0] === 0x50 && f.data[1] === 0x4b && f.data[2] === 0x03 && f.data[3] === 0x04;

/**
 * Export files for the parser. A single .zip is expanded (bounded against zip bombs);
 * otherwise each uploaded file keeps its relative path (browsers send webkitRelativePath).
 */
export function toExportFiles(files: UploadedFile[], maxBytes: number): InputFile[] {
  const out: InputFile[] = [];
  for (const f of files) {
    if (isZip(f)) {
      let total = 0;
      let tooBig = false;
      const entries = unzipSync(new Uint8Array(f.data), {
        filter: (e) => {
          if (e.name.endsWith('/')) return false;
          total += e.originalSize;
          if (total > maxBytes) tooBig = true;
          return !tooBig;
        },
      });
      if (tooBig) throw new HttpError(413, 'too-large', 'Zip content exceeds the upload limit');
      for (const [name, data] of Object.entries(entries)) out.push({ path: name, data });
    } else {
      out.push({ path: f.filename.replace(/\\/g, '/'), data: new Uint8Array(f.data) });
    }
  }
  return out;
}
