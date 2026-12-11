import { createHash } from 'node:crypto';
import { fileTypeFromBuffer } from 'file-type';
import { unsupportedType, badRequest } from '../lib/errors.js';

export interface ValidatedUpload {
  filename: string;
  mimeType: 'text/plain' | 'text/markdown';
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
 * Content-Type. TXT and Markdown are accepted now; PDF/DOCX are detected and
 * cleanly rejected until their parsers land (next step).
 */
export async function validateUpload(file?: Express.Multer.File): Promise<ValidatedUpload> {
  if (!file || file.size === 0) throw badRequest('no_file', 'No file was uploaded.');

  const buffer = file.buffer;
  const ext = extensionOf(file.originalname);
  const sniff = await fileTypeFromBuffer(buffer);

  // PDF / DOCX are real binary types file-type recognizes — reject for now.
  if (sniff?.mime === 'application/pdf' || ext === 'pdf') {
    throw unsupportedType('PDF support is coming next. TXT and Markdown work today.');
  }
  if (
    sniff?.mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    ext === 'docx'
  ) {
    throw unsupportedType('Word (.docx) support is coming next. TXT and Markdown work today.');
  }

  // Text formats: file-type returns nothing, so verify it's valid UTF-8.
  if ((ext === 'txt' || ext === 'md' || ext === 'markdown') && isUtf8(buffer)) {
    return {
      filename: file.originalname,
      mimeType: ext === 'txt' ? 'text/plain' : 'text/markdown',
      sha256: createHash('sha256').update(buffer).digest('hex'),
      buffer,
    };
  }

  throw unsupportedType('Only .txt and .md files are supported right now.');
}
