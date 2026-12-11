// Shared shapes across the ingestion pipeline (see docs/LLD.md §5).

/** A structural unit of a page. Tables keep their rows intact. */
export type Block =
  | { kind: 'heading'; text: string; level: number }
  | { kind: 'para'; text: string }
  | { kind: 'table'; text: string; rows: string[]; header: string | null };

export interface ParsedPage {
  pageNo: number;
  blocks: Block[];
  /** Normalized page text (blocks joined), stored in `pages` and used for highlight offsets. */
  text: string;
}

export interface ParseResult {
  pages: ParsedPage[];
  pageCount: number;
  /** Pages with no extractable text (image-only). 0 for text formats. */
  scannedPages: number;
}

/** A chunk ready to embed and store (everything except embedding + generated tsv). */
export interface ChunkInput {
  ord: number;
  pageStart: number;
  pageEnd: number;
  heading: string | null;
  kind: 'text' | 'table';
  text: string;
  charStart: number;
  charEnd: number;
}

/** A parser turns raw bytes into pages of blocks. */
export type Parser = (buffer: Buffer, filename: string) => Promise<ParseResult>;

/** Thrown by a parser when the file can't be turned into text. */
export class ParseError extends Error {
  constructor(public readonly userMessage: string) {
    super(userMessage);
    this.name = 'ParseError';
  }
}
