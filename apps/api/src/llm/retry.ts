// Retry with exponential backoff + jitter, plus the typed errors the rest of
// the app reacts to (docs/LLD.md §7.6).

/** The provider refused due to rate limiting, after retries were exhausted. */
export class RateLimitedError extends Error {
  constructor(message = 'The AI service is busy. Please try again in a minute.') {
    super(message);
    this.name = 'RateLimitedError';
  }
}

/** The provider could not be reached or returned a non-retryable failure. */
export class LlmUnavailableError extends Error {
  constructor(message = 'The AI service is unavailable right now.') {
    super(message);
    this.name = 'LlmUnavailableError';
  }
}

export interface Retryability {
  retry: boolean;
  /** If the server told us how long to wait (e.g. Retry-After). */
  retryAfterMs?: number;
  /** True when the terminal error should surface as a rate-limit. */
  rateLimited?: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface RetryOptions {
  retries?: number;
  baseMs?: number;
  maxMs?: number;
}

/**
 * Run `fn`, retrying while `classify` says the error is transient. On the final
 * failure, throws RateLimitedError (if the last error was a rate limit) or the
 * original error wrapped as LlmUnavailableError.
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  classify: (err: unknown) => Retryability,
  opts: RetryOptions = {},
): Promise<T> {
  const retries = opts.retries ?? 3;
  const base = opts.baseMs ?? 1000;
  const max = opts.maxMs ?? 8000;

  let attempt = 0;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      const c = classify(err);
      if (!c.retry || attempt >= retries) {
        if (c.rateLimited) throw new RateLimitedError();
        if (err instanceof RateLimitedError || err instanceof LlmUnavailableError) throw err;
        throw new LlmUnavailableError(err instanceof Error ? err.message : undefined);
      }
      const backoff = Math.min(max, base * 2 ** attempt) * (0.5 + Math.random());
      await sleep(c.retryAfterMs ?? backoff);
      attempt++;
    }
  }
}

/** Standard HTTP-status classifier for provider calls. */
export function classifyHttpStatus(status: number | undefined, retryAfterMs?: number): Retryability {
  if (status === 429) return { retry: true, rateLimited: true, retryAfterMs };
  if (status !== undefined && status >= 500) return { retry: true };
  // Network errors have no status — treat as transient once.
  if (status === undefined) return { retry: true };
  return { retry: false };
}

/** L2-normalize a vector (pgvector cosine distance assumes unit-ish vectors). */
export function l2normalize(vec: number[]): number[] {
  const norm = Math.sqrt(vec.reduce((s, x) => s + x * x, 0));
  return norm === 0 ? vec : vec.map((x) => x / norm);
}
