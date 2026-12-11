import type { DocumentDTO, ResolveResult, VersionStatus } from '@docchat/shared';
import { withUser, type Tx } from '../db/prisma.js';
import { config } from '../config.js';
import { budgetExceeded, conflict, notFound } from '../lib/errors.js';
import { normalizeNameKey } from './filename.js';
import type { ValidatedUpload } from './upload.js';

function utcDayStart(d = new Date()): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

/** Check and consume one unit of today's upload budget; rolls back if over. */
async function consumeUploadBudget(tx: Tx, userId: string): Promise<void> {
  const row = await tx.usageDaily.upsert({
    where: { userId_day: { userId, day: utcDayStart() } },
    create: { userId, day: utcDayStart(), uploads: 1 },
    update: { uploads: { increment: 1 } },
  });
  if (row.uploads > config.DAILY_UPLOAD_LIMIT) {
    throw budgetExceeded(
      `You've reached today's limit of ${config.DAILY_UPLOAD_LIMIT} uploads. It resets at midnight UTC.`,
    );
  }
}

export interface CreatedVersion {
  documentId: string;
  versionId: string;
  versionNo: number;
}

/**
 * Find a document in THIS conversation whose normalized name matches the
 * filename — the signal that an upload should become a new version (R3) rather
 * than a second document.
 */
export async function resolveDocument(
  userId: string,
  conversationId: string,
  filename: string,
): Promise<ResolveResult> {
  const nameKey = normalizeNameKey(filename);
  return withUser(userId, async (tx) => {
    const doc = await tx.document.findFirst({
      where: { conversationId, nameKey },
      orderBy: { updatedAt: 'desc' },
    });
    return {
      match: doc ? { id: doc.id, name: doc.name, versionNo: doc.latestVersionNo } : null,
    };
  });
}

/** Create a brand-new document in a conversation, version 1 queued for ingestion. */
export async function createDocument(
  userId: string,
  conversationId: string,
  file: ValidatedUpload,
): Promise<CreatedVersion> {
  return withUser(userId, async (tx) => {
    const convo = await tx.conversation.findUnique({ where: { id: conversationId } });
    if (!convo) throw notFound('Conversation not found.');
    await consumeUploadBudget(tx, userId);
    const doc = await tx.document.create({
      data: {
        userId,
        conversationId,
        name: file.filename,
        nameKey: normalizeNameKey(file.filename),
        latestVersionNo: 1,
      },
    });
    return insertVersion(tx, userId, doc.id, 1, file);
  });
}

/** Add a new version to an existing document and queue it. */
export async function addVersion(
  userId: string,
  documentId: string,
  file: ValidatedUpload,
): Promise<CreatedVersion> {
  return withUser(userId, async (tx) => {
    const doc = await tx.document.findUnique({ where: { id: documentId } });
    if (!doc) throw notFound('Document not found.');

    // Reject an exact re-upload of the currently active version.
    if (doc.activeVersionId) {
      const active = await tx.documentVersion.findUnique({ where: { id: doc.activeVersionId } });
      if (active?.sha256 === file.sha256) {
        throw conflict('identical_version', 'This file is identical to the current version.');
      }
    }

    await consumeUploadBudget(tx, userId);
    const nextNo = doc.latestVersionNo + 1;
    await tx.document.update({
      where: { id: documentId },
      data: { latestVersionNo: nextNo, name: file.filename, nameKey: normalizeNameKey(file.filename) },
    });
    return insertVersion(tx, userId, documentId, nextNo, file);
  });
}

async function insertVersion(
  tx: Tx,
  userId: string,
  documentId: string,
  versionNo: number,
  file: ValidatedUpload,
): Promise<CreatedVersion> {
  const version = await tx.documentVersion.create({
    data: {
      userId,
      documentId,
      versionNo,
      filename: file.filename,
      mimeType: file.mimeType,
      sizeBytes: file.buffer.length,
      sha256: file.sha256,
      status: 'queued',
      blob: { create: { userId, data: new Uint8Array(file.buffer) } },
    },
  });
  await tx.job.create({ data: { userId, versionId: version.id } });
  return { documentId, versionId: version.id, versionNo };
}

type VersionRow = {
  id: string;
  versionNo: number;
  status: VersionStatus | 'superseded';
  progress: number;
  error: string | null;
  pageCount: number | null;
  scannedPages: number;
  summary: string | null;
  suggestedQs: unknown;
  injectionFlag: boolean;
};

function toDTO(
  doc: { id: string; name: string; activeVersionId: string | null; updatedAt: Date },
  versions: VersionRow[],
): DocumentDTO {
  const active = versions.find((v) => v.id === doc.activeVersionId);
  const latest = versions.reduce((a, b) => (b.versionNo > a.versionNo ? b : a), versions[0]!);
  const primary = active ?? latest;
  const pending =
    latest.id !== active?.id && !['ready', 'failed', 'superseded'].includes(latest.status)
      ? { versionNo: latest.versionNo, status: latest.status as VersionStatus, progress: latest.progress }
      : undefined;

  return {
    id: doc.id,
    name: doc.name,
    versionNo: primary.versionNo,
    status: primary.status as VersionStatus,
    progress: primary.progress,
    error: primary.error ?? undefined,
    pageCount: primary.pageCount ?? undefined,
    scannedPages: primary.scannedPages,
    summary: active?.summary ?? undefined,
    suggestedQuestions: Array.isArray(active?.suggestedQs)
      ? (active.suggestedQs as string[])
      : undefined,
    injectionFlag: active?.injectionFlag ?? primary.injectionFlag,
    pendingVersion: pending,
    updatedAt: doc.updatedAt.toISOString(),
  };
}

/** List the documents uploaded into one conversation. */
export async function listDocuments(
  userId: string,
  conversationId: string,
): Promise<DocumentDTO[]> {
  return withUser(userId, async (tx) => {
    const docs = await tx.document.findMany({
      where: { conversationId },
      orderBy: { createdAt: 'asc' },
      include: { versions: { orderBy: { versionNo: 'asc' } } },
    });
    return docs.filter((d) => d.versions.length > 0).map((d) => toDTO(d, d.versions as VersionRow[]));
  });
}

export async function getDocument(userId: string, id: string): Promise<DocumentDTO> {
  return withUser(userId, async (tx) => {
    const doc = await tx.document.findUnique({
      where: { id },
      include: { versions: { orderBy: { versionNo: 'asc' } } },
    });
    if (!doc || doc.versions.length === 0) throw notFound('Document not found.');
    return toDTO(doc, doc.versions as VersionRow[]);
  });
}

export async function getPage(
  userId: string,
  id: string,
  pageNo: number,
): Promise<{ pageNo: number; text: string }> {
  return withUser(userId, async (tx) => {
    const doc = await tx.document.findUnique({ where: { id } });
    if (!doc?.activeVersionId) throw notFound('Document not found.');
    const page = await tx.page.findUnique({
      where: { versionId_pageNo: { versionId: doc.activeVersionId, pageNo } },
    });
    if (!page) throw notFound('Page not found.');
    return { pageNo: page.pageNo, text: page.text };
  });
}

/**
 * Hard-delete the document and everything derived from it, and redact any chat
 * answers that cited it (docs/LLD.md §8.1).
 */
export async function deleteDocument(userId: string, id: string): Promise<void> {
  await withUser(userId, async (tx) => {
    const doc = await tx.document.findUnique({ where: { id } });
    if (!doc) throw notFound('Document not found.');

    await tx.$executeRaw`
      UPDATE messages
         SET content = 'This answer was removed because a document it was based on was deleted.',
             status = 'redacted'
       WHERE id IN (SELECT message_id FROM message_sources WHERE document_id = ${id}::uuid)
    `;
    await tx.$executeRaw`
      DELETE FROM message_sources
       WHERE message_id IN (SELECT message_id FROM message_sources WHERE document_id = ${id}::uuid)
    `;
    // Cascades remove versions, blobs, pages, chunks and jobs.
    await tx.document.delete({ where: { id } });
  });
}
