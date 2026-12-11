import type { LlmProvider } from './provider.js';
import { FakeProvider } from './fake.js';
import { GeminiProvider } from './gemini.js';
import { OllamaProvider } from './ollama.js';
import { config, isTest } from '../config.js';
import { logger } from '../lib/logger.js';

let instance: LlmProvider | undefined;

/**
 * Returns the active LLM provider, built once from config.LLM_PROVIDER.
 * Tests (and anyone setting LLM_FAKE=1) use the deterministic fake so no key or
 * network is needed; otherwise it's Gemini or local Ollama.
 */
export function getProvider(): LlmProvider {
  if (instance) return instance;

  if (isTest || process.env.LLM_FAKE === '1') {
    instance = new FakeProvider();
    logger.warn('Using the FAKE LLM provider (deterministic, offline).');
  } else if (config.LLM_PROVIDER === 'ollama') {
    instance = new OllamaProvider();
    logger.info({ embedModel: instance.embedModel }, 'LLM provider: Ollama (local)');
  } else {
    instance = new GeminiProvider();
    logger.info({ embedModel: instance.embedModel }, 'LLM provider: Gemini');
  }
  return instance;
}

/** Test seam: override the provider (e.g. with a scripted fake). */
export function setProvider(p: LlmProvider): void {
  instance = p;
}
