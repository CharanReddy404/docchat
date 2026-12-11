// Provider-agnostic LLM interface. Everything in the app talks to this; the
// concrete Gemini / Ollama / fake implementations live beside it. Keeping it
// narrow (embed, generate, stream) is what lets us swap providers and run a
// deterministic fake in tests and local dev.

export interface JsonSchema {
  // Minimal shape; real providers map this to their structured-output config.
  type: 'object';
  properties: Record<string, unknown>;
  required?: string[];
}

export interface GenRequest {
  system: string;
  user: string;
  model: 'chat' | 'fast';
  temperature?: number;
  maxTokens?: number;
  json?: JsonSchema;
}

export interface LlmProvider {
  /** Identifier stored on each chunk so retrieval only mixes same-model vectors. */
  readonly embedModel: string;
  /** L2-normalized embeddings of length EMBED_DIM, one per input text. */
  embed(texts: string[], task: 'document' | 'query'): Promise<number[][]>;
  /** One-shot generation (used for condense + summary). */
  generate(req: GenRequest): Promise<string>;
  /** Streaming generation (used for chat answers). */
  stream(req: GenRequest, signal?: AbortSignal): AsyncIterable<string>;
}
