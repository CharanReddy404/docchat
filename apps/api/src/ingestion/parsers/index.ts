import { ParseError, type ParseResult } from '../types.js';
import { parseText } from './text.js';
import { parseDocx } from './docx.js';
import { parsePdf } from './pdf.js';

/** Routes a file to the right parser by MIME type. */
export async function parse(
  buffer: Buffer,
  filename: string,
  mimeType: string,
): Promise<ParseResult> {
  switch (mimeType) {
    case 'text/plain':
    case 'text/markdown':
      return parseText(buffer, filename);
    case 'application/pdf':
      return parsePdf(buffer, filename);
    case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
      return parseDocx(buffer, filename);
    default:
      throw new ParseError(`No parser is available for ${mimeType}.`);
  }
}
