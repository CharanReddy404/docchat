import { GoogleGenAI, Type, type Schema } from '@google/genai';
import { config } from '../config.js';
import type { GenRequest, JsonSchema, LlmProvider } from './provider.js';
import { classifyHttpStatus, l2normalize, withRetry, type Retryability } from './retry.js';

const EMBED_BATCH = 100;

/** Map a provider-agnostic request's model slot to a configured Gemini model. */
function modelName(slot: 'chat' | 'fast'): string {
  return slot === 'fast' ? config.GEMINI_FAST_MODEL : config.GEMINI_CHAT_MODEL;
}

/** Extract an HTTP-ish status from a GenAI SDK error for retry classification. */
function classifyGemini(err: unknown): Retryability {
  const anyErr = err as { status?: number; code?: number; message?: string };
  const status =
    typeof anyErr?.status === 'number'
      ? anyErr.status
      : typeof anyErr?.code === 'number'
        ? anyErr.code
        : undefined;
  if (status !== undefined) return classifyHttpStatus(status);
  const msg = anyErr?.message ?? '';
  if (/RESOURCE_EXHAUSTED|429|rate.?limit/i.test(msg)) return { retry: true, rateLimited: true };
  if (/UNAVAILABLE|503|500|deadline|timeout/i.test(msg)) return { retry: true };
  return { retry: true }; // unknown network error: one retry
}

/** Convert our minimal JsonSchema into a Gemini responseSchema. */
function toGeminiSchema(schema: JsonSchema): Schema {
  const convert = (node: unknown): Schema => {
    const n = node as { type?: string; properties?: Record<string, unknown>; items?: unknown; required?: string[] };
    switch (n.type) {
      case 'string':
        return { type: Type.STRING };
      case 'number':
        return { type: Type.NUMBER };
      case 'boolean':
        return { type: Type.BOOLEAN };
      case 'array':
        return { type: Type.ARRAY, items: n.items ? convert(n.items) : { type: Type.STRING } };
      case 'object':
      default: {
        const properties: Record<string, Schema> = {};
        for (const [k, v] of Object.entries(n.properties ?? {})) properties[k] = convert(v);
        return { type: Type.OBJECT, properties, required: n.required };
      }
    }
  };
  return convert(schema);
}

/** Google Gemini provider. */
export class GeminiProvider implements LlmProvider {
  readonly embedModel = config.GEMINI_EMBED_MODEL;
  private readonly ai: GoogleGenAI;

  constructor() {
    this.ai = new GoogleGenAI({ apiKey: config.GEMINI_API_KEY! });
  }

  async embed(texts: string[], task: 'document' | 'query'): Promise<number[][]> {
    const taskType = task === 'query' ? 'RETRIEVAL_QUERY' : 'RETRIEVAL_DOCUMENT';
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += EMBED_BATCH) {
      const batch = texts.slice(i, i + EMBED_BATCH);
      const resp = await withRetry(
        () =>
          this.ai.models.embedContent({
            model: this.embedModel,
            contents: batch,
            config: { taskType, outputDimensionality: config.EMBED_DIM },
          }),
        classifyGemini,
      );
      const embeddings = resp.embeddings ?? [];
      if (embeddings.length !== batch.length) {
        throw new Error(`embedding count mismatch: got ${embeddings.length} for ${batch.length}`);
      }
      for (const e of embeddings) out.push(l2normalize(e.values ?? []));
    }
    return out;
  }

  async generate(req: GenRequest): Promise<string> {
    const resp = await withRetry(
      () =>
        this.ai.models.generateContent({
          model: modelName(req.model),
          contents: req.user,
          config: {
            systemInstruction: req.system,
            temperature: req.temperature ?? 0.1,
            maxOutputTokens: req.maxTokens ?? 800,
            ...(req.json
              ? { responseMimeType: 'application/json', responseSchema: toGeminiSchema(req.json) }
              : {}),
          },
        }),
      classifyGemini,
    );
    return resp.text ?? '';
  }

  async *stream(req: GenRequest, signal?: AbortSignal): AsyncIterable<string> {
    // Streaming isn't retried mid-flight; a pre-stream failure still is.
    const stream = await withRetry(
      () =>
        this.ai.models.generateContentStream({
          model: modelName(req.model),
          contents: req.user,
          config: {
            systemInstruction: req.system,
            temperature: req.temperature ?? 0.1,
            maxOutputTokens: req.maxTokens ?? 800,
            abortSignal: signal,
          },
        }),
      classifyGemini,
    );
    for await (const chunk of stream) {
      if (signal?.aborted) return;
      const text = chunk.text;
      if (text) yield text;
    }
  }
}
