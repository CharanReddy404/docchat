import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts', 'src/**/*.test.ts'],
    environment: 'node',
    // Force the deterministic fake provider in tests regardless of a sourced .env.
    env: { NODE_ENV: 'test', LLM_FAKE: '1' },
    testTimeout: 20_000,
    hookTimeout: 20_000,
    // Integration tests share one Postgres; run files serially to avoid
    // cross-test interference on the same rows.
    fileParallelism: false,
  },
});
