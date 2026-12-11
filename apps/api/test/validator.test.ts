import { describe, expect, it } from 'vitest';
import { validateAnswer, stripMarkupAndLinks } from '../src/chat/validator.js';

const supplied = new Set(['S1', 'S2']);

describe('citation validator', () => {
  it('accepts an answer that cites supplied sources', () => {
    const r = validateAnswer('The notice period is 60 days [S1].', supplied);
    expect(r.status).toBe('answered');
    expect(r.citedLabels).toEqual(['S1']);
  });

  it('maps NOT_FOUND to a refusal', () => {
    expect(validateAnswer('NOT_FOUND', supplied).status).toBe('not_found');
    expect(validateAnswer('NOT_FOUND\nThe docs do not say.', supplied).status).toBe('not_found');
  });

  it('rejects an answer with no citations', () => {
    expect(validateAnswer('It is probably 30 days.', supplied).status).toBe('rejected');
  });

  it('rejects an answer citing a source we did not supply', () => {
    expect(validateAnswer('See [S9] for details.', supplied).status).toBe('rejected');
  });

  it('dedupes and orders cited labels by first use', () => {
    const r = validateAnswer('A [S2]. B [S1]. C [S2].', supplied);
    expect(r.citedLabels).toEqual(['S2', 'S1']);
  });

  it('strips images and links from an accepted answer', () => {
    const r = validateAnswer('See ![x](http://evil/a.png) the [policy](http://evil) [S1].', supplied);
    expect(r.status).toBe('answered');
    expect(r.content).not.toContain('http://evil');
    expect(r.content).toContain('policy');
  });
});

describe('stripMarkupAndLinks', () => {
  it('removes html tags', () => {
    expect(stripMarkupAndLinks('hello <img src=x> <b>world</b>')).toBe('hello  world');
  });
});
