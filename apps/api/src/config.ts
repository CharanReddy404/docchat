import { z } from 'zod';

/**
 * All process configuration, validated once at boot. Importing `config` from
 * anywhere gives a typed, already-checked object; a bad env fails fast with a
 * readable message instead of surfacing as a runtime error later.
 */
const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    API_PORT: z.coerce.number().int().positive().default(4000),
    WEB_ORIGIN: z.string().url().default('http://localhost:3000'),

    DATABASE_URL: z.string().min(1),
    DATABASE_OWNER_URL: z.string().min(1),
    DATABASE_APP_PASSWORD: z.string().min(1),

    JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),

    LLM_PROVIDER: z.enum(['gemini', 'ollama']).default('gemini'),
    GEMINI_API_KEY: z.string().optional(),
    // Google retired the Gemini 2.5 line for new API keys (2.5 models 404 with
    // "no longer available to new users"), and 3.x "flash" runs a large thinking
    // budget that can't be disabled, making it ~30s/response — too slow for chat.
    // flash-lite is fast, grounded well enough for RAG synthesis, and available
    // to new keys. Override per-deployment if you have access to a larger model.
    GEMINI_CHAT_MODEL: z.string().default('gemini-3.5-flash-lite'),
    GEMINI_FAST_MODEL: z.string().default('gemini-3.5-flash-lite'),
    GEMINI_EMBED_MODEL: z.string().default('gemini-embedding-001'),
    OLLAMA_URL: z.string().url().default('http://localhost:11434'),
    OLLAMA_CHAT_MODEL: z.string().default('qwen2.5:7b-instruct'),
    OLLAMA_EMBED_MODEL: z.string().default('nomic-embed-text'),
    EMBED_DIM: z.coerce.number().int().positive().default(768),

    MAX_UPLOAD_MB: z.coerce.number().int().positive().default(20),
    MAX_PAGES: z.coerce.number().int().positive().default(300),
    DAILY_CHAT_LIMIT: z.coerce.number().int().positive().default(60),
    DAILY_UPLOAD_LIMIT: z.coerce.number().int().positive().default(30),
    RETRIEVAL_TOP_K: z.coerce.number().int().positive().default(8),
    RELEVANCE_MIN_SIM: z.coerce.number().min(0).max(1).default(0.5),
  })
  .superRefine((env, ctx) => {
    if (env.LLM_PROVIDER === 'gemini' && !env.GEMINI_API_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['GEMINI_API_KEY'],
        message: 'GEMINI_API_KEY is required when LLM_PROVIDER=gemini',
      });
    }
    if (env.EMBED_DIM !== 768) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['EMBED_DIM'],
        message:
          'EMBED_DIM must be 768 to match the vector(768) column. Changing it requires a new migration.',
      });
    }
  });

function load() {
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n');
    // eslint-disable-next-line no-console
    console.error(`Invalid environment configuration:\n${issues}`);
    process.exit(1);
  }
  return parsed.data;
}

export const config = load();
export type Config = typeof config;

export const isProd = config.NODE_ENV === 'production';
export const isTest = config.NODE_ENV === 'test';
