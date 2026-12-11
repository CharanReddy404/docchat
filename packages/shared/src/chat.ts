import { z } from 'zod';

export const ANSWER_STATUSES = [
  'answered',
  'not_found',
  'rejected',
  'error',
  'redacted',
] as const;
export type AnswerStatus = (typeof ANSWER_STATUSES)[number];

export const sendMessageInput = z.object({
  text: z.string().trim().min(1).max(2000),
  documentIds: z.array(z.string().uuid()).max(50).optional(),
});
export type SendMessageInput = z.infer<typeof sendMessageInput>;

export interface SourceRef {
  label: string; // 'S1'..'S8'
  documentId: string;
  docName: string;
  versionNo: number;
  pageStart: number;
  pageEnd: number;
  snippet: string;
}

export interface MessageDTO {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status?: AnswerStatus;
  sources?: SourceRef[];
  createdAt: string;
}

export interface ConversationDTO {
  id: string;
  title: string;
  messages: MessageDTO[];
}

// ---- Server-Sent Events over the chat endpoint (see LLD §7.5) ----
export type ChatSSEEvent =
  | { type: 'meta'; userMessageId: string; assistantMessageId: string; sources: SourceRef[] }
  | { type: 'delta'; text: string }
  | { type: 'final'; status: AnswerStatus; content: string; citations: SourceRef[] }
  | { type: 'error'; code: ChatErrorCode; message: string };

export type ChatErrorCode =
  | 'rate_limited'
  | 'budget_exceeded'
  | 'llm_unavailable'
  | 'internal';

export const NOT_FOUND_MESSAGE =
  "I couldn't find an answer to that in your documents.";
export const REJECTED_MESSAGE =
  "I couldn't produce an answer I could verify against your documents. Try rephrasing, or open the sources below.";
export const REDACTED_MESSAGE =
  'This answer was removed because a document it was based on was deleted.';
