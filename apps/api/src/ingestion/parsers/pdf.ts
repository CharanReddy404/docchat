import { config } from '../../config.js';
import { ParseError, type Block, type ParsedPage, type ParseResult } from '../types.js';
import { renderBlocks } from './text.js';

/** One positioned text run from pdf.js. */
interface Item {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Line {
  y: number;
  maxH: number;
  items: Item[];
  /** Cells split at wide horizontal gaps (column separators). */
  cells: { text: string; x: number }[];
}

/**
 * Parser for PDF, using pdf.js text layout. We reconstruct lines from positioned
 * glyph runs, split lines into cells at wide horizontal gaps, and group runs of
 * multi-cell lines into tables (columns aligned by x-position). Headings are
 * detected by font size. Image-only pages are counted as scanned (no OCR).
 * See docs/LLD.md §5 (R4: long PDFs with tables).
 */
export async function parsePdf(buffer: Buffer, _filename?: string): Promise<ParseResult> {
  // Legacy build runs in Node without a browser worker.
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

  let doc;
  try {
    doc = await pdfjs.getDocument({
      data: new Uint8Array(buffer),
      isEvalSupported: false,
      useSystemFonts: true,
      // Keep pdf.js quiet; it logs per-page warnings for many real PDFs.
      verbosity: 0,
    }).promise;
  } catch {
    throw new ParseError("We couldn't open this PDF. It may be encrypted or corrupted.");
  }

  if (doc.numPages > config.MAX_PAGES) {
    await doc.destroy();
    throw new ParseError(
      `This PDF has ${doc.numPages} pages; the limit is ${config.MAX_PAGES}. Please split it.`,
    );
  }

  const pages: ParsedPage[] = [];
  let scannedPages = 0;

  try {
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      const items: Item[] = [];
      for (const it of content.items as { str: string; transform: number[]; width: number; height: number }[]) {
        if (!('str' in it) || !it.str) continue;
        items.push({
          str: it.str,
          x: it.transform[4]!,
          y: it.transform[5]!,
          w: it.width,
          h: it.height || Math.abs(it.transform[3]!),
        });
      }
      page.cleanup();

      if (items.every((i) => i.str.trim() === '')) {
        scannedPages++;
        pages.push({ pageNo: n, blocks: [], text: '' });
        continue;
      }

      const blocks = blocksFromItems(items);
      pages.push({ pageNo: n, blocks, text: renderBlocks(blocks) });
    }
  } finally {
    await doc.destroy();
  }

  if (pages.every((p) => p.text.trim() === '')) {
    throw new ParseError(
      'This PDF has no extractable text — it looks like scanned images. OCR is not supported yet.',
    );
  }

  return { pages, pageCount: pages.length, scannedPages };
}

function medianOf(nums: number[]): number {
  if (nums.length === 0) return 0;
  const s = [...nums].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

/** Reconstruct lines, then classify into heading / table / paragraph blocks. */
function blocksFromItems(items: Item[]): Block[] {
  const medH = medianOf(items.map((i) => i.h).filter((h) => h > 0)) || 10;

  // Group into lines by y (PDF origin is bottom-left, so larger y = higher).
  const byY = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: Line[] = [];
  const yTol = Math.max(2, medH * 0.5);
  for (const it of byY) {
    const line = lines[lines.length - 1];
    if (line && Math.abs(line.y - it.y) <= yTol) {
      line.items.push(it);
      line.maxH = Math.max(line.maxH, it.h);
    } else {
      lines.push({ y: it.y, maxH: it.h, items: [it], cells: [] });
    }
  }

  // Split each line into cells at wide gaps. pdf.js emits wide whitespace runs
  // to span column gaps, so a blank item wider than `gap` is a column separator;
  // narrow blanks are ordinary spaces. Positional gaps split cells too.
  const gap = Math.max(medH * 1.4, 12);
  for (const line of lines) {
    line.items.sort((a, b) => a.x - b.x);
    let cur = '';
    let cellX = line.items.find((i) => i.str.trim() !== '')?.x ?? line.items[0]?.x ?? 0;
    let prevEnd = -Infinity;
    let breakCell = false;

    const flush = () => {
      if (cur.trim()) line.cells.push({ text: cur.trim(), x: cellX });
      cur = '';
    };

    for (const it of line.items) {
      if (it.str.trim() === '') {
        if (it.w > gap) breakCell = true;
        else if (cur) cur += ' ';
        continue; // whitespace never advances prevEnd
      }
      if (breakCell || (prevEnd !== -Infinity && it.x - prevEnd > gap)) {
        flush();
        cellX = it.x;
        breakCell = false;
      }
      cur += it.str;
      prevEnd = it.x + it.w;
    }
    flush();
  }

  const blocks: Block[] = [];
  let paragraph: string[] = [];
  const flushPara = () => {
    const text = paragraph.join(' ').replace(/\s+/g, ' ').trim();
    if (text) blocks.push({ kind: 'para', text });
    paragraph = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const text = line.cells.map((c) => c.text).join(' ').trim();
    if (!text) continue;

    // A run of >=2 consecutive multi-cell lines is a table.
    if (line.cells.length >= 2 && isTableStart(lines, i)) {
      flushPara();
      let j = i;
      const run: Line[] = [];
      while (j < lines.length && lines[j]!.cells.length >= 2) run.push(lines[j++]!);
      blocks.push(buildTable(run));
      i = j - 1;
      continue;
    }

    // Heading: notably larger text, short, single column.
    if (line.maxH >= medH * 1.25 && line.cells.length <= 2 && text.length <= 120) {
      flushPara();
      blocks.push({ kind: 'heading', level: line.maxH >= medH * 1.6 ? 1 : 2, text });
      continue;
    }

    // Paragraph: break when the vertical gap to the next line is large.
    paragraph.push(text);
    const next = lines[i + 1];
    if (next && line.y - next.y > line.maxH * 1.8) flushPara();
  }
  flushPara();
  return blocks;
}

/** True when this line and the next form a table (both multi-cell). */
function isTableStart(lines: Line[], i: number): boolean {
  const next = lines[i + 1];
  return !!next && next.cells.length >= 2;
}

/** Align a run of multi-cell lines into columns by clustering cell x-positions. */
function buildTable(run: Line[]): Block {
  const xs = run.flatMap((l) => l.cells.map((c) => c.x)).sort((a, b) => a - b);
  const tol = 20;
  const centers: number[] = [];
  for (const x of xs) {
    const last = centers[centers.length - 1];
    if (last === undefined || x - last > tol) centers.push(x);
    else centers[centers.length - 1] = (last + x) / 2;
  }

  const colOf = (x: number): number => {
    let best = 0;
    let bestD = Infinity;
    centers.forEach((c, idx) => {
      const d = Math.abs(c - x);
      if (d < bestD) {
        bestD = d;
        best = idx;
      }
    });
    return best;
  };

  const rows: string[] = [];
  for (const line of run) {
    const cols: string[] = new Array(centers.length).fill('');
    for (const cell of line.cells) {
      const idx = colOf(cell.x);
      cols[idx] = cols[idx] ? `${cols[idx]} ${cell.text}` : cell.text;
    }
    rows.push(`| ${cols.map((c) => c.replace(/\|/g, '/')).join(' | ')} |`);
  }
  return { kind: 'table', rows, header: rows[0]!, text: rows.join('\n') };
}
