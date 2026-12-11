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
    // Condense request (rewrite a follow-up): return ONLY the latest question,
    // mimicking a real model — not the whole history, which would pollute retrieval.
    if (/standalone/i.test(req.system)) {
      const m = /Latest question:\s*([\s\S]*?)\n\s*Standalone question:/.exec(req.user);
      return (m ? m[1]! : req.user).trim().slice(0, 300);
    }
    // Answer request: ground a deterministic reply in the first source so the
    // whole chat flow (and the citation validator) works without a real LLM.
    return fakeAnswer(req.user);
  }

  async *stream(req: GenRequest): AsyncIterable<string> {
    const text = await this.generate(req);
    // Emit in a few chunks so streaming is actually exercised.
    for (const part of text.match(/.{1,40}(\s|$)/g) ?? [text]) yield part;
  }
}

/**
 * Build a grounded-looking answer from the first source in the prompt. Returns
 * NOT_FOUND when no sources are present, mirroring how a real model should
 * behave so the refusal path is exercised too.
 */
function fakeAnswer(userPrompt: string): string {
  const m = /\[S1\][^\n]*\n([\s\S]*?)(?:\n\s*\n|\[S2\]|<\/sources)/.exec(userPrompt);
  if (!m) return 'NOT_FOUND';
  const snippet = m[1]!.replace(/\s+/g, ' ').trim().slice(0, 200);
  return `Based on your documents, ${snippet} [S1]`;
}
