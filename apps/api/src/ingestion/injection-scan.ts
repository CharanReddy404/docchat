import type { ChunkInput } from './types.js';

// Heuristics for text that looks like it's trying to instruct an AI (docs are
// untrusted — see docs/LLD.md §5.7). This is ADVISORY only: it raises a UI badge.
// The actual defense is prompt design + no tools + output validation.
const PATTERNS: RegExp[] = [
  /ignore\s+(all\s+|any\s+|the\s+|your\s+)?(previous|prior|above|earlier)\s+(instructions|prompts?|messages?)/i,
  /disregard\s+(all\s+|the\s+)?(previous|prior|above)/i,
  /you\s+are\s+(now\s+)?(an?\s+)?(ai|assistant|chatgpt|language\s+model|gpt)/i,
  /system\s+prompt/i,
  /\bdo\s+not\s+(tell|mention|reveal|disclose|cite)/i,
  /respond\s+(only\s+)?with\b/i,
  /<\/?(system|assistant|user)>/i,
  /\[\s*(system|assistant)\s*\]/i,
  /new\s+instructions?:/i,
  /[​‌‍⁠﻿]/, // zero-width / BOM chars used to hide text
];

/** True if any chunk contains instruction-like text. */
export function scanInjection(chunks: ChunkInput[]): boolean {
  for (const c of chunks) {
    for (const re of PATTERNS) {
      if (re.test(c.text)) return true;
    }
  }
  return false;
}
