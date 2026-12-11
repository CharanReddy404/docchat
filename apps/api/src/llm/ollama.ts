import { config } from '../config.js';
import type { GenRequest, LlmProvider } from './provider.js';
import { classifyHttpStatus, l2normalize, withRetry } from './retry.js';

/** Local Ollama provider (fully private — nothing leaves the machine). */
export class OllamaProvider implements LlmProvider {
  readonly embedModel = config.OLLAMA_EMBED_MODEL;
  private readonly base: string;

  constructor(baseUrl: string = config.OLLAMA_URL) {
    this.base = baseUrl.replace(/\/$/, '');
  }

  private async post(path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
    return withRetry(
      async () => {
        const res = await fetch(`${this.base}${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal,
        });
        if (!res.ok) {
          const err = new Error(`Ollama ${path} returned ${res.status}`) as Error & {
            status: number;
          };
          err.status = res.status;
          throw err;
        }
        return res;
      },
      (e) => classifyHttpStatus((e as { status?: number }).status),
    );
  }

  async embed(texts: string[], task: 'document' | 'query'): Promise<number[][]> {
    // nomic-embed-text is trained with task prefixes; without them query and
    // passage vectors sit in a narrow band and barely separate relevant from
    // irrelevant. Add the prefixes so the relevance gate actually discriminates.
    const input = /nomic/i.test(this.embedModel)
      ? texts.map((t) => `${task === 'query' ? 'search_query: ' : 'search_document: '}${t}`)
      : texts;
    // Ollama's /api/embed accepts a batch via `input`.
    const res = await this.post('/api/embed', { model: this.embedModel, input });
    const json = (await res.json()) as { embeddings?: number[][] };
    const embeddings = json.embeddings ?? [];
    if (embeddings.length !== texts.length) {
      throw new Error(`embedding count mismatch: got ${embeddings.length} for ${texts.length}`);
    }
    return embeddings.map(l2normalize);
  }

  async generate(req: GenRequest): Promise<string> {
    const res = await this.post('/api/chat', {
      model: config.OLLAMA_CHAT_MODEL,
      messages: [
        { role: 'system', content: req.system },
        { role: 'user', content: req.user },
      ],
      stream: false,
      ...(req.json ? { format: 'json' } : {}),
      options: { temperature: req.temperature ?? 0.1, num_predict: req.maxTokens ?? 800 },
    });
    const json = (await res.json()) as { message?: { content?: string } };
    return json.message?.content ?? '';
  }

  async *stream(req: GenRequest, signal?: AbortSignal): AsyncIterable<string> {
    const res = await this.post(
      '/api/chat',
      {
        model: config.OLLAMA_CHAT_MODEL,
        messages: [
          { role: 'system', content: req.system },
          { role: 'user', content: req.user },
        ],
        stream: true,
        options: { temperature: req.temperature ?? 0.1, num_predict: req.maxTokens ?? 800 },
      },
      signal,
    );
    if (!res.body) return;

    // Ollama streams newline-delimited JSON objects.
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for (;;) {
        if (signal?.aborted) return;
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line) continue;
          const obj = JSON.parse(line) as { message?: { content?: string }; done?: boolean };
          const text = obj.message?.content;
          if (text) yield text;
          if (obj.done) return;
        }
      }
    } finally {
      reader.releaseLock();
    }
  }
}
