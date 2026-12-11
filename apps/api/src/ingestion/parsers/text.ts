import { ParseError, type Block, type ParsedPage, type ParseResult } from '../types.js';

export const PSEUDO_PAGE_CHARS = 3000; // TXT/DOCX have no pages; paginate for citations.

function decodeUtf8(buffer: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw new ParseError("We couldn't read this file as text. It may be binary or corrupted.");
  }
}

/** Is this line a Markdown table row? e.g. `| a | b |` or `a | b` */
function isTableRow(line: string): boolean {
  return line.includes('|') && line.replace(/[^|]/g, '').length >= 1 && /\S/.test(line);
}

/** Is this the `|---|---|` separator under a Markdown table header? */
function isTableSeparator(line: string): boolean {
  return /^\s*\|?[\s:-]*\|[\s:|_-]*$/.test(line) && line.includes('-');
}

function normalizeRow(line: string): string {
  const cells = line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
  return `| ${cells.join(' | ')} |`;
}

/**
 * Parser for TXT and Markdown. Produces heading / paragraph / table blocks and
 * groups them into pseudo-pages (~3000 chars) so every chunk gets a page number.
 * Markdown tables are kept as whole rows (never split later).
 */
export async function parseText(buffer: Buffer, _filename?: string): Promise<ParseResult> {
  const content = decodeUtf8(buffer).replace(/\r\n?/g, '\n');
  const lines = content.split('\n');

  const blocks: Block[] = [];
  let paragraph: string[] = [];

  const flushParagraph = () => {
    const text = paragraph.join(' ').trim();
    if (text) blocks.push({ kind: 'para', text });
    paragraph = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();

    // Markdown heading.
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading) {
      flushParagraph();
      blocks.push({ kind: 'heading', level: heading[1]!.length, text: heading[2]!.trim() });
      continue;
    }

    // Table: a run of pipe rows (optionally with a separator line).
    if (isTableRow(trimmed) && !isTableSeparator(trimmed)) {
      flushParagraph();
      const rows: string[] = [];
      let j = i;
      while (j < lines.length) {
        const l = lines[j]!.trim();
        if (isTableSeparator(l)) {
          j++;
          continue;
        }
        if (!isTableRow(l)) break;
        rows.push(normalizeRow(l));
        j++;
      }
      if (rows.length >= 2) {
        blocks.push({ kind: 'table', rows, header: rows[0]!, text: rows.join('\n') });
        i = j - 1;
        continue;
      }
      // A single pipe line isn't really a table — treat as prose.
    }

    if (trimmed === '') {
      flushParagraph();
      continue;
    }
    paragraph.push(trimmed);
  }
  flushParagraph();

  if (blocks.length === 0) {
    throw new ParseError('This file appears to be empty.');
  }

  return paginate(blocks);
}

/** Groups blocks into ~PSEUDO_PAGE_CHARS pages, keeping each block whole.
 * Shared by the DOCX parser, which is also paginated (Word has no page bytes). */
export function paginate(blocks: Block[]): ParseResult {
  const pages: ParsedPage[] = [];
  let current: Block[] = [];
  let currentChars = 0;
  let pageNo = 1;

  const flushPage = () => {
    if (current.length === 0) return;
    pages.push({ pageNo, blocks: current, text: renderBlocks(current) });
    pageNo++;
    current = [];
    currentChars = 0;
  };

  for (const block of blocks) {
    const size = block.text.length;
    if (currentChars > 0 && currentChars + size > PSEUDO_PAGE_CHARS) flushPage();
    current.push(block);
    currentChars += size;
  }
  flushPage();

  return { pages, pageCount: pages.length, scannedPages: 0 };
}

export function renderBlocks(blocks: Block[]): string {
  return blocks
    .map((b) => (b.kind === 'heading' ? `${'#'.repeat(b.level)} ${b.text}` : b.text))
    .join('\n\n');
}
