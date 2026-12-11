import { describe, expect, it } from 'vitest';
import {
  withRetry,
  classifyHttpStatus,
  l2normalize,
  RateLimitedError,
  LlmUnavailableError,
} from '../src/llm/retry.js';
import { FakeProvider } from '../src/llm/fake.js';

describe('l2normalize', () => {
  it('returns a unit vector', () => {
    const v = l2normalize([3, 4]);
    const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
    expect(norm).toBeCloseTo(1, 10);
  });
  it('leaves a zero vector alone', () => {
    expect(l2normalize([0, 0])).toEqual([0, 0]);
  });
});

describe('classifyHttpStatus', () => {
  it('treats 429 as a retryable rate limit', () => {
    expect(classifyHttpStatus(429)).toMatchObject({ retry: true, rateLimited: true });
  });
  it('retries 5xx, not 4xx (except 429)', () => {
    expect(classifyHttpStatus(503).retry).toBe(true);
    expect(classifyHttpStatus(400).retry).toBe(false);
  });
});

describe('withRetry', () => {
  it('retries then succeeds', async () => {
    let calls = 0;
    const result = await withRetry(
      async () => {
        calls++;
        if (calls < 3) throw Object.assign(new Error('boom'), { status: 503 });
        return 'ok';
      },
      (e) => classifyHttpStatus((e as { status?: number }).status),
      { baseMs: 1, maxMs: 2 },
    );
    expect(result).toBe('ok');
    expect(calls).toBe(3);
  });

  it('surfaces a rate limit after exhausting retries', async () => {
    await expect(
      withRetry(
        async () => {
          throw Object.assign(new Error('429'), { status: 429 });
        },
        (e) => classifyHttpStatus((e as { status?: number }).status),
        { retries: 2, baseMs: 1, maxMs: 2 },
      ),
    ).rejects.toBeInstanceOf(RateLimitedError);
  });

  it('wraps a non-rate-limit terminal error as unavailable', async () => {
    await expect(
      withRetry(
        async () => {
          throw Object.assign(new Error('nope'), { status: 503 });
        },
        () => ({ retry: false }),
        { retries: 0 },
      ),
    ).rejects.toBeInstanceOf(LlmUnavailableError);
  });
});

describe('FakeProvider', () => {
  it('produces deterministic, normalized, correctly-sized embeddings', async () => {
    const p = new FakeProvider();
    const [a1] = await p.embed(['hello world'], 'document');
    const [a2] = await p.embed(['hello world'], 'document');
    const [b] = await p.embed(['something different entirely'], 'document');
    expect(a1).toHaveLength(768);
    expect(a1).toEqual(a2); // deterministic
    expect(a1).not.toEqual(b);
    const norm = Math.sqrt(a1!.reduce((s, x) => s + x * x, 0));
    expect(norm).toBeCloseTo(1, 6);
  });
});
