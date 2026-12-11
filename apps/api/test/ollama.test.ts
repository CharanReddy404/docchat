import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OllamaProvider } from '../src/llm/ollama.js';

/**
 * Exercises OllamaProvider's HTTP wiring and NDJSON stream parsing against a
 * canned mock server — no model download needed. Validates the fragile bits:
 * batch embeddings, non-streaming chat, and streamed newline-delimited chunks.
 */
describe('OllamaProvider (mock server)', () => {
  let server: Server;
  let url = '';
  let lastEmbedInput: string[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const payload = JSON.parse(body || '{}');
        if (req.url === '/api/embed') {
          const input = payload.input as string[];
          lastEmbedInput = input;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ embeddings: input.map(() => [3, 4]) }));
        } else if (req.url === '/api/chat' && payload.stream) {
          res.setHeader('content-type', 'application/x-ndjson');
          res.write(JSON.stringify({ message: { content: 'Hello' }, done: false }) + '\n');
          res.write(JSON.stringify({ message: { content: ' world' }, done: true }) + '\n');
          res.end();
        } else if (req.url === '/api/chat') {
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ message: { content: 'full answer' } }));
        } else {
          res.statusCode = 404;
          res.end();
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (addr && typeof addr === 'object') url = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(() => {
    server.close();
  });

  it('embeds a batch and L2-normalizes', async () => {
    const p = new OllamaProvider(url);
    const vecs = await p.embed(['a', 'b'], 'document');
    expect(vecs).toHaveLength(2);
    expect(vecs[0]).toEqual([0.6, 0.8]); // [3,4] normalized
  });

  it('adds nomic task prefixes so query/document vectors separate', async () => {
    const p = new OllamaProvider(url); // default embed model is nomic-embed-text
    await p.embed(['the notice period'], 'query');
    expect(lastEmbedInput).toEqual(['search_query: the notice period']);
    await p.embed(['chunk text'], 'document');
    expect(lastEmbedInput).toEqual(['search_document: chunk text']);
  });

  it('non-streaming generate returns the message content', async () => {
    const p = new OllamaProvider(url);
    expect(await p.generate({ model: 'chat', system: 's', user: 'u' })).toBe('full answer');
  });

  it('stream yields the content chunks in order', async () => {
    const p = new OllamaProvider(url);
    let out = '';
    for await (const t of p.stream({ model: 'chat', system: 's', user: 'u' })) out += t;
    expect(out).toBe('Hello world');
  });
});
