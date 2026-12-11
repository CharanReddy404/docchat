import { ParseError, type ParseResult } from '../types.js';
import { parseText } from './text.js';

/**
 * Routes a file to the right parser by MIME type. TXT and Markdown are supported
 * now; PDF and DOCX parsers (with table extraction) land in the next step and
 * are rejected at upload time until then.
 */
export async function parse(
  buffer: Buffer,
  filename: string,
  mimeType: string,
): Promise<ParseResult> {
  switch (mimeType) {
    case 'text/plain':
    case 'text/markdown':
      return parseText(buffer, filename);
    default:
      throw new ParseError(`No parser is available for ${mimeType}.`);
  }
}
