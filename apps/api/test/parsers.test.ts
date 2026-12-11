import { describe, expect, it } from 'vitest';
import { parse } from '../src/ingestion/parsers/index.js';
import { makePdf, makeDocx } from './helpers/fixtures.js';

describe('PDF parser', () => {
  it('extracts a title, paragraph and a table with aligned columns', async () => {
    const result = await parse(makePdf(), 'report.pdf', 'application/pdf');
    expect(result.pageCount).toBe(1);
    expect(result.scannedPages).toBe(0);

    const blocks = result.pages[0]!.blocks;
    const heading = blocks.find((b) => b.kind === 'heading');
    const table = blocks.find((b) => b.kind === 'table');
    expect(heading?.text).toContain('Quarterly Revenue Report');

    // The two-column layout is recognised as a table, rows kept intact.
    expect(table).toBeTruthy();
    if (table?.kind === 'table') {
      expect(table.rows.length).toBe(3);
      expect(table.rows[0]).toContain('Region');
      expect(table.rows[0]).toContain('Revenue');
      expect(table.rows[1]).toContain('North');
      expect(table.rows[1]).toContain('1200');
    }
  });
});

describe('DOCX parser', () => {
  it('extracts heading, paragraph and table from a Word document', async () => {
    const result = await parse(
      makeDocx(),
      'handbook.docx',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    const blocks = result.pages.flatMap((p) => p.blocks);

    expect(blocks.some((b) => b.kind === 'heading' && b.text === 'Employee Handbook')).toBe(true);
    expect(blocks.some((b) => b.kind === 'para' && b.text.includes('notice period is 60 days'))).toBe(
      true,
    );

    const table = blocks.find((b) => b.kind === 'table');
    expect(table).toBeTruthy();
    if (table?.kind === 'table') {
      expect(table.rows[0]).toBe('| Region | Revenue |');
      expect(table.rows[1]).toBe('| North | 1200 |');
    }
  });
});
