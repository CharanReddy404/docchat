'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { DocumentDTO, ResolveResult } from '@docchat/shared';
import { apiFetch, ApiError } from '../../lib/api';
import { Nav } from '../../components/Nav';

async function uploadFile(path: string, file: File): Promise<void> {
  const form = new FormData();
  form.append('file', file);
  const res = await fetch(`/api${path}`, { method: 'POST', body: form, credentials: 'include' });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body?.error?.code ?? 'error', body?.error?.message ?? 'Upload failed');
  }
}

const STATUS_LABEL: Record<string, string> = {
  queued: 'Queued',
  parsing: 'Reading',
  embedding: 'Indexing',
  summarizing: 'Summarizing',
  ready: 'Ready',
  failed: 'Failed',
};

export default function DocumentsPage() {
  const router = useRouter();
  const [docs, setDocs] = useState<DocumentDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{ documents: DocumentDTO[] }>('/documents');
      setDocs(res.documents);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) router.replace('/login');
    }
  }, [router]);

  useEffect(() => {
    void load();
  }, [load]);

  // Poll while anything is still processing.
  useEffect(() => {
    if (!docs?.some((d) => !['ready', 'failed'].includes(d.status) || d.pendingVersion)) return;
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
  }, [docs, load]);

  async function onFiles(files: FileList | null) {
    if (!files?.length) return;
    setError(null);
    setBusy(true);
    try {
      for (const file of Array.from(files)) {
        const { match } = await apiFetch<ResolveResult>('/documents/resolve', {
          method: 'POST',
          body: JSON.stringify({ filename: file.name }),
        });
        if (match) {
          const replace = window.confirm(
            `"${match.name}" already exists (v${match.versionNo}). Upload this as a new version (replace)?`,
          );
          if (replace) await uploadFile(`/documents/${match.id}/versions`, file);
          else await uploadFile('/documents', file);
        } else {
          await uploadFile('/documents', file);
        }
      }
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Upload failed.');
    } finally {
      setBusy(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  }

  async function remove(doc: DocumentDTO) {
    if (!window.confirm(`Delete "${doc.name}"? This also removes answers that cited it.`)) return;
    await apiFetch(`/documents/${doc.id}`, { method: 'DELETE' }).catch(() => {});
    await load();
  }

  function askAbout(question: string) {
    sessionStorage.setItem('docchat:seed', question);
    router.push('/chat');
  }

  return (
    <div className="min-h-screen">
      <Nav />
      <main className="mx-auto max-w-3xl px-6 py-8">
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-semibold">Your documents</h1>
          <label className="cursor-pointer rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-700">
            {busy ? 'Uploading…' : 'Upload'}
            <input
              ref={fileInput}
              type="file"
              accept=".txt,.md,.markdown,.pdf,.docx"
              multiple
              className="hidden"
              disabled={busy}
              onChange={(e) => onFiles(e.target.files)}
            />
          </label>
        </div>
        <p className="mt-1 text-xs text-neutral-400">TXT, Markdown, PDF and Word (.docx) supported.</p>
        {error && <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

        <div className="mt-6 space-y-3">
          {docs?.length === 0 && (
            <p className="rounded-lg border border-dashed border-neutral-300 p-8 text-center text-neutral-500">
              No documents yet. Upload one to start chatting with it.
            </p>
          )}
          {docs?.map((doc) => (
            <div key={doc.id} className="rounded-lg border border-neutral-200 p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-medium">{doc.name}</span>
                    <span className="text-xs text-neutral-400">v{doc.versionNo}</span>
                    {doc.injectionFlag && (
                      <span
                        title="This document contains text that looks like instructions to an AI. Answers treat it as plain content."
                        className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800"
                      >
                        ⚠ review
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 text-xs text-neutral-500">
                    {doc.status === 'ready' ? (
                      <span>{doc.pageCount} page(s) · Ready</span>
                    ) : doc.status === 'failed' ? (
                      <span className="text-red-600">{doc.error ?? 'Failed'}</span>
                    ) : (
                      <span>
                        {STATUS_LABEL[doc.status] ?? doc.status}… {doc.progress}%
                      </span>
                    )}
                    {doc.pendingVersion && (
                      <span className="ml-2 text-neutral-400">
                        (v{doc.pendingVersion.versionNo} {STATUS_LABEL[doc.pendingVersion.status]}…)
                      </span>
                    )}
                  </div>
                </div>
                <button
                  onClick={() => remove(doc)}
                  className="shrink-0 text-xs text-neutral-400 hover:text-red-600"
                >
                  Delete
                </button>
              </div>

              {doc.summary && (
                <p className="mt-2 border-t border-neutral-100 pt-2 text-sm text-neutral-600">
                  {doc.summary}
                </p>
              )}
              {doc.suggestedQuestions && doc.suggestedQuestions.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {doc.suggestedQuestions.map((q) => (
                    <button
                      key={q}
                      onClick={() => askAbout(q)}
                      className="rounded-full border border-neutral-300 px-2.5 py-1 text-xs text-neutral-600 hover:bg-neutral-100"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      </main>
    </div>
  );
}
