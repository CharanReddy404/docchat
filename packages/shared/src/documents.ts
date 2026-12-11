import { z } from 'zod';

export const VERSION_STATUSES = [
  'queued',
  'parsing',
  'embedding',
  'summarizing',
  'ready',
  'failed',
] as const;
export type VersionStatus = (typeof VERSION_STATUSES)[number];

export const resolveInput = z.object({
  filename: z.string().min(1).max(512),
});
export type ResolveInput = z.infer<typeof resolveInput>;

export interface ResolveResult {
  match: { id: string; name: string; versionNo: number } | null;
}

export interface VersionMeta {
  versionNo: number;
  status: VersionStatus | 'superseded';
  filename: string;
  sizeBytes: number;
  createdAt: string;
  readyAt: string | null;
}

export interface DocumentDTO {
  id: string;
  name: string;
  versionNo: number;
  status: VersionStatus;
  progress: number;
  error?: string;
  pageCount?: number;
  scannedPages: number;
  summary?: string;
  suggestedQuestions?: string[];
  injectionFlag: boolean;
  /** A newer version indexing while the current one stays active. */
  pendingVersion?: { versionNo: number; status: VersionStatus; progress: number };
  updatedAt: string;
}

/** Accepted upload types, by extension and sniffed MIME. */
export const ACCEPTED_MIME = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
  'text/markdown',
] as const;
export const ACCEPTED_EXTENSIONS = ['.pdf', '.docx', '.txt', '.md'] as const;
