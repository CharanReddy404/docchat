import type { LlmProvider } from './provider.js';
import { FakeProvider } from './fake.js';
import { logger } from '../lib/logger.js';

let instance: LlmProvider | undefined;

/**
 * Returns the active LLM provider. Today this is always the deterministic fake
 * provider — the Gemini and Ollama implementations (and the switch on
 * config.LLM_PROVIDER) land in the next step. Centralizing construction here
 * means nothing else in the app knows which provider it's using.
 */
export function getProvider(): LlmProvider {
  if (!instance) {
    instance = new FakeProvider();
    logger.warn(
      'Using the FAKE LLM provider (deterministic, offline). Real Gemini/Ollama providers arrive next.',
    );
  }
  return instance;
}

/** Test seam: override the provider (e.g. with a scripted fake). */
export function setProvider(p: LlmProvider): void {
  instance = p;
}
