import type { Block, ChunkInput, ParsedPage } from './types.js';

// Token budget, estimated as chars/4 (see docs/LLD.md §5.5).
const TARGET_TOKENS = 450;
const MAX_TOKENS = 700;
const OVERLAP_TOKENS = 60;
const CHARS_PER_TOKEN = 4;
const TARGET_CHARS = TARGET_TOKENS * CHARS_PER_TOKEN;
const MAX_CHARS = MAX_TOKENS * CHARS_PER_TOKEN;
const OVERLAP_CHARS = OVERLAP_TOKENS * CHARS_PER_TOKEN;

const estTokens = (s: string) => Math.ceil(s.length / CHARS_PER_TOKEN);

/** Split a long paragraph at sentence boundaries into <= TARGET_CHARS pieces. */
function splitToTarget(text: string): string[] {
  if (text.length <= MAX_CHARS) return [text];
  const sentences = text.split(/(?<=[.!?])\s+/);
  const pieces: string[] = [];
  let buf = '';
  for (const s of sentences) {
    if (buf && buf.length + s.length + 1 > TARGET_CHARS) {
      pieces.push(buf.trim());
      buf = '';
    }
    buf = buf ? `${buf} ${s}` : s;
    // A single monster sentence: hard-wrap it.
    while (buf.length > MAX_CHARS) {
      pieces.push(buf.slice(0, TARGET_CHARS));
      buf = buf.slice(TARGET_CHARS);
    }
  }
  if (buf.trim()) pieces.push(buf.trim());
  return pieces;
}

/** Last ~OVERLAP_CHARS of a chunk, snapped to a sentence start, for continuity. */
function overlapTail(text: string): string {
  if (text.length <= OVERLAP_CHARS) return text;
  const tail = text.slice(text.length - OVERLAP_CHARS);
  const m = /[.!?]\s+(.*)$/s.exec(tail);
  return (m?.[1] ?? tail).trim();
}

function headingLabel(path: { level: number; text: string }[]): string | null {
  if (path.length === 0) return null;
  return path.map((h) => h.text).join(' > ');
}

/** Best-effort char offset of `needle` within the starting page's text. */
function offsetIn(pageText: string, needle: string): { start: number; end: number } {
  const probe = needle.slice(0, 80);
  const idx = pageText.indexOf(probe);
  const start = idx >= 0 ? idx : 0;
  return { start, end: Math.min(pageText.length, start + needle.length) };
}

/**
 * Turns parsed pages into retrievable chunks:
 * - prose accumulates to ~TARGET_TOKENS (hard cap MAX), split at sentence bounds,
 *   with a small sentence overlap between consecutive prose chunks;
 * - tables become their own chunks, never split mid-row, with the header row
 *   repeated at the top of every table chunk so each is self-describing;
 * - every chunk records its page range, nearest heading, and a char offset into
 *   the starting page for highlight.
 */
export function chunk(pages: ParsedPage[]): ChunkInput[] {
  const chunks: ChunkInput[] = [];
  let ord = 0;
  const headingPath: { level: number; text: string }[] = [];

  // Prose accumulator.
  let buf: { text: string; pageStart: number; pageEnd: number; pageText: string } | null = null;
  let carry = ''; // overlap text to seed the next prose chunk

  const pushChunk = (c: Omit<ChunkInput, 'ord'>) => {
    chunks.push({ ord: ord++, ...c });
  };

  const flushProse = () => {
    if (!buf) return;
    const text = buf.text.trim();
    if (text) {
      const { start, end } = offsetIn(buf.pageText, text);
      pushChunk({
        pageStart: buf.pageStart,
        pageEnd: buf.pageEnd,
        heading: headingLabel(headingPath),
        kind: 'text',
        text,
        charStart: start,
        charEnd: end,
      });
      carry = overlapTail(text);
    }
    buf = null;
  };

  const items = pages.flatMap((p) =>
    p.blocks.map((block) => ({ block, pageNo: p.pageNo, pageText: p.text })),
  );

  for (const { block, pageNo, pageText } of items) {
    if (block.kind === 'heading') {
      flushProse();
      carry = '';
      // Keep the heading path trimmed to this level (drop deeper/sibling levels).
      while (headingPath.length && headingPath[headingPath.length - 1]!.level >= block.level) {
        headingPath.pop();
      }
      headingPath.push({ level: block.level, text: block.text });
      continue;
    }

    if (block.kind === 'table') {
      flushProse();
      carry = '';
      emitTable(block, pageNo, pageText, headingPath, pushChunk);
      continue;
    }

    // Paragraph.
    for (const piece of splitToTarget(block.text)) {
      if (buf && estTokens(buf.text) + estTokens(piece) > TARGET_TOKENS) flushProse();
      if (!buf) {
        const seed = carry ? `${carry} ` : '';
        carry = '';
        buf = {
          text: `${seed}${piece}`,
          pageStart: pageNo,
          pageEnd: pageNo,
          pageText,
        };
      } else {
        buf.text += `\n\n${piece}`;
        buf.pageEnd = pageNo;
      }
    }
  }
  flushProse();

  return chunks;
}

/** Emit one or more table chunks, repeating the header row in each. */
function emitTable(
  block: Extract<Block, { kind: 'table' }>,
  pageNo: number,
  pageText: string,
  headingPath: { level: number; text: string }[],
  pushChunk: (c: Omit<ChunkInput, 'ord'>) => void,
): void {
  const header = block.header;
  const bodyRows = header ? block.rows.slice(1) : block.rows;
  const heading = headingLabel(headingPath);

  const emit = (rows: string[]) => {
    const text = (header ? [header, ...rows] : rows).join('\n');
    const { start, end } = offsetIn(pageText, rows[0] ?? header ?? '');
    pushChunk({
      pageStart: pageNo,
      pageEnd: pageNo,
      heading,
      kind: 'table',
      text,
      charStart: start,
      charEnd: end,
    });
  };

  let group: string[] = [];
  let size = header ? header.length : 0;
  for (const row of bodyRows) {
    if (group.length && size + row.length > MAX_CHARS) {
      emit(group);
      group = [];
      size = header ? header.length : 0;
    }
    group.push(row);
    size += row.length + 1;
  }
  if (group.length || (header && bodyRows.length === 0)) emit(group);
}
