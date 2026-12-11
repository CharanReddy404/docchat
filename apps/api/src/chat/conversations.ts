import type { ConversationDTO, MessageDTO, SourceRef } from '@docchat/shared';
import { withUser, type Tx } from '../db/prisma.js';
import { notFound } from '../lib/errors.js';

export async function createConversation(userId: string): Promise<{ id: string }> {
  return withUser(userId, async (tx) => {
    const c = await tx.conversation.create({ data: { userId } });
    return { id: c.id };
  });
}

export async function listConversations(
  userId: string,
): Promise<{ id: string; title: string; updatedAt: string }[]> {
  return withUser(userId, async (tx) => {
    const rows = await tx.conversation.findMany({ orderBy: { updatedAt: 'desc' } });
    return rows.map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt.toISOString() }));
  });
}

export async function getConversation(userId: string, id: string): Promise<ConversationDTO> {
  return withUser(userId, async (tx) => {
    const convo = await tx.conversation.findUnique({
      where: { id },
      include: {
        messages: {
          orderBy: { createdAt: 'asc' },
          include: { sources: true },
        },
      },
    });
    if (!convo) throw notFound('Conversation not found.');
    return {
      id: convo.id,
      title: convo.title,
      messages: convo.messages.map(toMessageDTO),
    };
  });
}

export async function renameConversation(
  userId: string,
  id: string,
  title: string,
): Promise<void> {
  await withUser(userId, async (tx) => {
    const res = await tx.conversation.updateMany({ where: { id }, data: { title } });
    if (res.count === 0) throw notFound('Conversation not found.');
  });
}

export async function deleteConversation(userId: string, id: string): Promise<void> {
  await withUser(userId, async (tx) => {
    const res = await tx.conversation.deleteMany({ where: { id } });
    if (res.count === 0) throw notFound('Conversation not found.');
  });
}

// --- helpers shared with the chat flow ---

type MessageRow = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status: string | null;
  createdAt: Date;
  sources: {
    label: string;
    documentId: string;
    docName: string;
    versionNo: number;
    pageStart: number;
    pageEnd: number;
    snippet: string;
  }[];
};

export function toMessageDTO(m: MessageRow): MessageDTO {
  const sources: SourceRef[] = m.sources
    .slice()
    .sort((a, b) => a.label.localeCompare(b.label))
    .map((s) => ({
      label: s.label,
      documentId: s.documentId,
      docName: s.docName,
      versionNo: s.versionNo,
      pageStart: s.pageStart,
      pageEnd: s.pageEnd,
      snippet: s.snippet,
    }));
  return {
    id: m.id,
    role: m.role,
    content: m.content,
    status: (m.status as MessageDTO['status']) ?? undefined,
    sources: sources.length ? sources : undefined,
    createdAt: m.createdAt.toISOString(),
  };
}

/** Load the recent turns of a conversation (for follow-up condensing). */
export async function recentTurns(
  tx: Tx,
  conversationId: string,
  limit = 6,
): Promise<{ role: string; content: string }[]> {
  const rows = await tx.message.findMany({
    where: { conversationId },
    orderBy: { createdAt: 'desc' },
    take: limit,
    select: { role: true, content: true },
  });
  return rows.reverse();
}
