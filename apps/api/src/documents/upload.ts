import { createHash } from 'node:crypto';
import { fileTypeFromBuffer } from 'file-type';
import { unsupportedType, badRequest } from '../lib/errors.js';

const PDF_MIME = 'application/pdf';
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export type UploadMime = 'text/plain' | 'text/markdown' | typeof PDF_MIME | typeof DOCX_MIME;

export interface ValidatedUpload {
  filename: string;
  mimeType: UploadMime;
  sha256: string;
  buffer: Buffer;
}

function isUtf8(buffer: Buffer): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return true;
  } catch {
    return false;
  }
}

function extensionOf(name: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(name);
  return m ? m[1]!.toLowerCase() : '';
}

/**
 * Validates an uploaded file by sniffed bytes + extension, not the client's
 * Content-Type. Accepts TXT, Markdown, PDF and DOCX; the sniffed magic bytes
 * must agree with the extension for the binary formats so a renamed file can't
 * slip past the right parser.
 */
export async function validateUpload(file?: Express.Multer.File): Promise<ValidatedUpload> {
  if (!file || file.size === 0) throw badRequest('no_file', 'No file was uploaded.');

  const buffer = file.buffer;
  const ext = extensionOf(file.originalname);
  // file-type throws on very short/odd buffers; a failed sniff just means "unknown".
  const sniff = await fileTypeFromBuffer(buffer).catch(() => undefined);
  const sha256 = createHash('sha256').update(buffer).digest('hex');
  const base = { filename: file.originalname, sha256, buffer };

  // PDF: trust the magic bytes.
  if (sniff?.mime === PDF_MIME || (ext === 'pdf' && buffer.subarray(0, 5).toString() === '%PDF-')) {
    return { ...base, mimeType: PDF_MIME };
  }

  // DOCX is a ZIP container; file-type reports the Office MIME when it's a real docx.
  if (sniff?.mime === DOCX_MIME) {
    return { ...base, mimeType: DOCX_MIME };
  }
  if (ext === 'docx') {
    throw unsupportedType("This file has a .docx name but isn't a valid Word document.");
  }

  // Text formats: file-type returns nothing, so verify it's valid UTF-8.
  if ((ext === 'txt' || ext === 'md' || ext === 'markdown') && !sniff && isUtf8(buffer)) {
    return { ...base, mimeType: ext === 'txt' ? 'text/plain' : 'text/markdown' };
  }

  throw unsupportedType('Supported file types: .txt, .md, .pdf and .docx.');
}
