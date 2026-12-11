import { createHash } from 'node:crypto';
import { config } from '../config.js';
import type { GenRequest, LlmProvider } from './provider.js';

/**
 * Deterministic, offline provider. Embeddings are hashed from the text so the
 * same text always yields the same vector and similar texts share leading words'
 * contributions — good enough for wiring the pipeline and writing tests without
 * a network, an API key, or cost. Real semantic quality comes from the Gemini /
 * Ollama providers (next step).
 */
export class FakeProvider implements LlmProvider {
  readonly embedModel = 'fake-hash-768';
  private readonly dim = config.EMBED_DIM;

  async embed(texts: string[], _task: 'document' | 'query'): Promise<number[][]> {
    return texts.map((t) => this.embedOne(t));
  }

  private embedOne(text: string): number[] {
    const vec = new Array<number>(this.dim).fill(0);
    // Sum per-token hashed contributions so overlapping words move vectors closer.
    const tokens = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
    for (const tok of tokens) {
      const h = createHash('sha256').update(tok).digest();
      for (let i = 0; i < this.dim; i++) {
        // Map each byte to [-1,1]; cycle the 32-byte digest across the dimension.
        vec[i]! += (h[i % h.length]! - 127.5) / 127.5;
      }
    }
    // L2-normalize (zero vector -> leave as zeros).
    const norm = Math.sqrt(vec.reduce((s, x) => s + x * x, 0));
    return norm === 0 ? vec : vec.map((x) => x / norm);
  }

  async generate(req: GenRequest): Promise<string> {
    if (req.json) {
      // Summary request: return valid JSON matching the expected shape.
      return JSON.stringify({
        summary: 'Automatically generated placeholder summary (fake provider).',
        suggestedQuestions: [
          'What is this document about?',
          'What are the key points?',
          'Who is it for?',
        ],
      });
    }
    return 'NOT_FOUND';
  }

  async *stream(req: GenRequest): AsyncIterable<string> {
    const text = await this.generate(req);
    yield text;
  }
}
