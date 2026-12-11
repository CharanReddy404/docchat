import { NOT_FOUND_MESSAGE, REJECTED_MESSAGE, type AnswerStatus } from '@docchat/shared';

export interface ValidationResult {
  status: AnswerStatus;
  content: string;
  /** Labels actually cited, in order of first use (for 'answered'). */
  citedLabels: string[];
}

/**
 * Validate a model answer against the labels we actually supplied (docs/LLD.md §7.4).
 * Proves citations are REAL (not that each supports its sentence — that's future work).
 */
export function validateAnswer(raw: string, suppliedLabels: Set<string>): ValidationResult {
  const text = raw.trim();

  // Explicit refusal.
  if (text === 'NOT_FOUND' || /^NOT_FOUND\b/.test(text)) {
    return { status: 'not_found', content: NOT_FOUND_MESSAGE, citedLabels: [] };
  }

  // Collect citation markers.
  const used: string[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(/\[S(\d+)\]/g)) {
    const label = `S${m[1]}`;
    if (!seen.has(label)) {
      seen.add(label);
      used.push(label);
    }
  }

  // Any citation to a source we didn't supply, or no citation at all -> reject.
  if (used.length === 0 || used.some((l) => !suppliedLabels.has(l))) {
    return { status: 'rejected', content: REJECTED_MESSAGE, citedLabels: [] };
  }

  // Defense in depth: strip any images/links/HTML that slipped through.
  const cleaned = stripMarkupAndLinks(text);
  return { status: 'answered', content: cleaned, citedLabels: used };
}

/** Remove markdown images, turn links into their text, and drop raw HTML tags. */
export function stripMarkupAndLinks(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '') // ![alt](url)
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // [text](url) -> text
    .replace(/<\/?[a-z][^>]*>/gi, '') // <tag>
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
