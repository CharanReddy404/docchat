import mammoth from 'mammoth';
import { parse as parseHtml, type HTMLElement } from 'node-html-parser';
import { ParseError, type Block, type ParseResult } from '../types.js';
import { paginate } from './text.js';

/**
 * Parser for Word .docx. mammoth converts the document to semantic HTML (which
 * preserves headings, paragraphs, lists and — crucially — tables), and we walk
 * that into heading / para / table blocks. Word has no page boundaries, so the
 * result is paginated into pseudo-pages like TXT (docs/LLD.md §5).
 */
export async function parseDocx(buffer: Buffer, _filename?: string): Promise<ParseResult> {
  let html: string;
  try {
    const result = await mammoth.convertToHtml({ buffer });
    html = result.value;
  } catch {
    throw new ParseError("We couldn't read this Word document. It may be corrupted.");
  }

  const root = parseHtml(html, { blockTextElements: { pre: true } });
  const blocks: Block[] = [];
  walk(root, blocks);

  if (blocks.length === 0) {
    throw new ParseError('This document appears to have no readable text.');
  }
  return paginate(blocks);
}

function walk(node: HTMLElement, out: Block[]): void {
  for (const child of node.childNodes) {
    const el = child as HTMLElement;
    if (!el.tagName) continue; // skip bare text nodes between blocks
    const tag = el.tagName.toLowerCase();

    const headingLevel = /^h([1-6])$/.exec(tag);
    if (headingLevel) {
      const text = clean(el.text);
      if (text) out.push({ kind: 'heading', level: Number(headingLevel[1]), text });
    } else if (tag === 'p') {
      const text = clean(el.text);
      if (text) out.push({ kind: 'para', text });
    } else if (tag === 'table') {
      const table = tableBlock(el);
      if (table) out.push(table);
    } else if (tag === 'ul' || tag === 'ol') {
      for (const li of el.querySelectorAll('li')) {
        const text = clean(li.text);
        if (text) out.push({ kind: 'para', text: `• ${text}` });
      }
    } else if (el.childNodes.length > 0) {
      walk(el, out); // containers (div, section, …)
    }
  }
}

function tableBlock(table: HTMLElement): Block | null {
  const rows: string[] = [];
  let header: string | null = null;
  for (const tr of table.querySelectorAll('tr')) {
    const cells = tr.querySelectorAll('th, td').map((c) => clean(c.text).replace(/\|/g, '/'));
    if (cells.length === 0 || cells.every((c) => c === '')) continue;
    const row = `| ${cells.join(' | ')} |`;
    rows.push(row);
    if (header === null && tr.querySelector('th')) header = row;
  }
  if (rows.length === 0) return null;
  if (header === null) header = rows[0]!;
  return { kind: 'table', rows, header, text: rows.join('\n') };
}

function clean(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}
