import { randomUUID } from 'node:crypto';
import type { AnswerStatus, SendMessageInput, SourceRef } from '@docchat/shared';
import { withUser } from '../db/prisma.js';
import { config } from '../config.js';
import { budgetExceeded, notFound } from '../lib/errors.js';
import { getProvider } from '../llm/index.js';
import { recentTurns } from './conversations.js';
import { retrieve, passesRelevanceGate } from './retriever.js';
import { buildAnswerPrompt, buildCondensePrompt, labelSources, type PromptSource } from './prompt.js';
import { validateAnswer } from './validator.js';

export interface SseEmitter {
  meta(userMessageId: string, assistantMessageId: string, sources: SourceRef[]): void;
  delta(text: string): void;
  final(status: AnswerStatus, content: string, citations: SourceRef[]): void;
}

function toSourceRef(s: PromptSource): SourceRef {
  return {
    label: s.label,
    documentId: s.documentId,
    docName: s.docName,
    versionNo: s.versionNo,
    pageStart: s.pageStart,
    pageEnd: s.pageEnd,
    snippet: s.text.slice(0, 600),
  };
}

function utcDayStart(d = new Date()): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

export interface Preflight {
  userMessageId: string;
  history: { role: string; content: string }[];
}

/**
 * Runs BEFORE the SSE stream opens so failures are clean JSON: verifies the
 * conversation, consumes a unit of the daily chat budget, snapshots prior turns,
 * and persists the user's message (titling a new conversation from it).
 */
export async function preflight(
  userId: string,
  conversationId: string,
  input: SendMessageInput,
): Promise<Preflight> {
  return withUser(userId, async (tx) => {
    const convo = await tx.conversation.findUnique({ where: { id: conversationId } });
    if (!convo) throw notFound('Conversation not found.');

    const usage = await tx.usageDaily.upsert({
      where: { userId_day: { userId, day: utcDayStart() } },
      create: { userId, day: utcDayStart(), chats: 1 },
      update: { chats: { increment: 1 } },
    });
    if (usage.chats > config.DAILY_CHAT_LIMIT) {
      throw budgetExceeded(
        `You've reached today's limit of ${config.DAILY_CHAT_LIMIT} questions. It resets at midnight UTC.`,
      );
    }

    const history = await recentTurns(tx, conversationId);

    const userMessage = await tx.message.create({
      data: {
        userId,
        conversationId,
        role: 'user',
        content: input.text,
        scopeDocIds: input.documentIds ?? [],
      },
    });

    await tx.conversation.update({
      where: { id: conversationId },
      data: {
        updatedAt: new Date(),
        ...(convo.title === 'New chat'
          ? { title: input.text.slice(0, 60) }
          : {}),
      },
    });

    return { userMessageId: userMessage.id, history };
  });
}

/**
 * Retrieve, (maybe) answer, validate, persist. Emits SSE events through `emit`.
 * The provider stream is abortable via `signal`; an aborted request persists no
 * assistant message (the user gave up).
 */
export async function runAnswer(
  userId: string,
  conversationId: string,
  input: SendMessageInput,
  pre: Preflight,
  emit: SseEmitter,
  signal: AbortSignal,
): Promise<void> {
  const provider = getProvider();
  const assistantMessageId = randomUUID();

  // Rewrite a follow-up into a standalone question when there's history.
  let query = input.text;
  if (pre.history.length > 0) {
    try {
      const condensed = (
        await provider.generate({ model: 'fast', ...buildCondensePrompt(pre.history, input.text) })
      ).trim();
      if (condensed) query = condensed;
    } catch {
      /* fall back to the raw question */
    }
  }

  const retrieval = await retrieve(userId, query, input.documentIds ?? null);
  const sources = labelSources(retrieval.candidates);
  const sourceRefs = sources.map(toSourceRef);

  emit.meta(pre.userMessageId, assistantMessageId, sourceRefs);

  // Relevance gate: don't even call the model when evidence is too weak.
  if (!passesRelevanceGate(retrieval)) {
    const { content } = validateAnswer('NOT_FOUND', new Set());
    await persistAssistant(userId, conversationId, assistantMessageId, 'not_found', content, []);
    emit.final('not_found', content, []);
    return;
  }

  // Stream the grounded answer.
  const { system, user } = buildAnswerPrompt(sources, query, input.text);
  let acc = '';
  try {
    for await (const chunk of provider.stream({ model: 'chat', system, user }, signal)) {
      if (signal.aborted) return; // client left: persist nothing
      acc += chunk;
      emit.delta(chunk);
    }
  } catch (err) {
    if (signal.aborted) return;
    throw err;
  }
  if (signal.aborted) return;

  const supplied = new Set(sources.map((s) => s.label));
  const result = validateAnswer(acc, supplied);
  const citations =
    result.status === 'answered'
      ? sources.filter((s) => result.citedLabels.includes(s.label)).map(toSourceRef)
      : [];

  await persistAssistant(
    userId,
    conversationId,
    assistantMessageId,
    result.status,
    result.content,
    citations,
  );
  emit.final(result.status, result.content, citations);
}

async function persistAssistant(
  userId: string,
  conversationId: string,
  id: string,
  status: AnswerStatus,
  content: string,
  citations: SourceRef[],
): Promise<void> {
  await withUser(userId, async (tx) => {
    await tx.message.create({
      data: { id, userId, conversationId, role: 'assistant', content, status },
    });
    if (citations.length) {
      await tx.messageSource.createMany({
        data: citations.map((c) => ({
          messageId: id,
          userId,
          label: c.label,
          documentId: c.documentId,
          versionNo: c.versionNo,
          docName: c.docName,
          pageStart: c.pageStart,
          pageEnd: c.pageEnd,
          snippet: c.snippet,
        })),
      });
    }
    await tx.conversation.update({ where: { id: conversationId }, data: { updatedAt: new Date() } });
  });
}
