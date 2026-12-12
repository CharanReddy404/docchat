'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { DocumentDTO, MessageDTO, SourceRef, ConversationDTO } from '@docchat/shared';
import { apiFetch, ApiError } from '../lib/api';
import { streamChat } from '../lib/sse';
import { Nav } from './Nav';
import { ConfirmDialog, type ConfirmOptions } from './ConfirmDialog';

interface ConvoSummary {
  id: string;
  title: string;
  updatedAt: string;
}

const LIVE_ID = '__live__';
const ACCEPT = '.txt,.md,.markdown,.pdf,.docx';

const STATUS_LABEL: Record<string, string> = {
  queued: 'Queued',
  parsing: 'Reading',
  embedding: 'Indexing',
  summarizing: 'Summarizing',
  ready: 'Ready',
  failed: 'Failed',
};

async function uploadTo(path: string, file: File): Promise<void> {
  const form = new FormData();
  form.append('file', file);
  const res = await fetch(`/api${path}`, { method: 'POST', body: form, credentials: 'include' });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(
      res.status,
      body?.error?.code ?? 'error',
      body?.error?.message ?? 'Upload failed',
    );
  }
}

export function ChatView({ conversationId }: { conversationId: string }) {
  const router = useRouter();
  const [conversations, setConversations] = useState<ConvoSummary[]>([]);
  const [messages, setMessages] = useState<MessageDTO[]>([]);
  const [documents, setDocuments] = useState<DocumentDTO[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [openSource, setOpenSource] = useState<SourceRef | null>(null);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [confirmOpts, setConfirmOpts] = useState<ConfirmOptions | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const addInput = useRef<HTMLInputElement>(null);

  const hasReadyDoc = documents.some((d) => d.status === 'ready');
  const anyProcessing = documents.some(
    (d) => !['ready', 'failed'].includes(d.status) || d.pendingVersion,
  );

  const loadConversations = useCallback(async () => {
    const res = await apiFetch<{ conversations: ConvoSummary[] }>('/conversations');
    setConversations(res.conversations);
  }, []);

  const loadDocuments = useCallback(async () => {
    const res = await apiFetch<{ documents: DocumentDTO[] }>(
      `/conversations/${conversationId}/documents`,
    );
    setDocuments(res.documents);
  }, [conversationId]);

  useEffect(() => {
    apiFetch<ConversationDTO>(`/conversations/${conversationId}`)
      .then((c) => setMessages(c.messages))
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) router.replace('/login');
      });
    void loadDocuments();
    void loadConversations();
  }, [conversationId, loadConversations, loadDocuments, router]);

  // Poll while any document (or a new version) is still being processed.
  useEffect(() => {
    if (!anyProcessing) return;
    const t = setInterval(loadDocuments, 2000);
    return () => clearInterval(t);
  }, [anyProcessing, loadDocuments]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const send = useCallback(
    async (text: string) => {
      const q = text.trim();
      if (!q || streaming || !hasReadyDoc) return;
      setInput('');
      setStreaming(true);
      setMessages((m) => [
        ...m,
        { id: `u_${Date.now()}`, role: 'user', content: q, createdAt: new Date().toISOString() },
        { id: LIVE_ID, role: 'assistant', content: '', createdAt: new Date().toISOString() },
      ]);

      let candidates: SourceRef[] = [];
      const patchLive = (p: Partial<MessageDTO>) =>
        setMessages((m) => m.map((msg) => (msg.id === LIVE_ID ? { ...msg, ...p } : msg)));

      await streamChat(conversationId, { text: q }, (e) => {
        if (e.type === 'meta') {
          candidates = e.sources;
          patchLive({ sources: e.sources });
        } else if (e.type === 'delta') {
          setMessages((m) =>
            m.map((msg) => (msg.id === LIVE_ID ? { ...msg, content: msg.content + e.text } : msg)),
          );
        } else if (e.type === 'final') {
          patchLive({
            content: e.content,
            status: e.status,
            sources:
              e.status === 'answered' ? e.citations : e.status === 'rejected' ? candidates : undefined,
          });
        } else if (e.type === 'error') {
          patchLive({ content: e.message, status: 'error', sources: undefined });
        }
      });

      setMessages((m) => m.map((msg) => (msg.id === LIVE_ID ? { ...msg, id: `a_${Date.now()}` } : msg)));
      setStreaming(false);
      void loadConversations();
    },
    [conversationId, streaming, hasReadyDoc, loadConversations],
  );

  const addDocuments = useCallback(
    async (files: FileList | File[] | null) => {
      const list = files ? Array.from(files) : [];
      if (!list.length) return;
      setUploadError(null);
      setUploadBusy(true);
      try {
        for (const file of list) {
          await uploadTo(`/conversations/${conversationId}/documents`, file);
        }
        await loadDocuments();
      } catch (err) {
        setUploadError(err instanceof ApiError ? err.message : 'Upload failed.');
      } finally {
        setUploadBusy(false);
        if (addInput.current) addInput.current.value = '';
      }
    },
    [conversationId, loadDocuments],
  );

  const uploadNewVersion = useCallback(
    async (docId: string, file: File) => {
      setUploadError(null);
      setUploadBusy(true);
      try {
        await uploadTo(`/conversations/${conversationId}/documents/${docId}/versions`, file);
        await loadDocuments();
      } catch (err) {
        setUploadError(err instanceof ApiError ? err.message : 'Upload failed.');
      } finally {
        setUploadBusy(false);
      }
    },
    [conversationId, loadDocuments],
  );

  const removeDocument = useCallback(
    (doc: DocumentDTO) => {
      setConfirmOpts({
        title: 'Delete document',
        message: `Delete "${doc.name}"? Answers in this chat that cited it are removed too.`,
        confirmLabel: 'Delete',
        onConfirm: async () => {
          await apiFetch(`/conversations/${conversationId}/documents/${doc.id}`, {
            method: 'DELETE',
          }).catch(() => {});
          await loadDocuments();
          // Reload the thread: redactions may have changed past answers.
          apiFetch<ConversationDTO>(`/conversations/${conversationId}`)
            .then((c) => setMessages(c.messages))
            .catch(() => {});
        },
      });
    },
    [conversationId, loadDocuments],
  );

  async function newChat() {
    const c = await apiFetch<{ id: string }>('/conversations', { method: 'POST' });
    router.push(`/chat/${c.id}`);
  }

  function startRename(c: ConvoSummary) {
    setEditingId(c.id);
    setDraftTitle(c.title);
  }

  async function commitRename(id: string) {
    const title = draftTitle.trim();
    setEditingId(null);
    const current = conversations.find((c) => c.id === id)?.title;
    if (!title || title === current) return;
    setConversations((cs) => cs.map((c) => (c.id === id ? { ...c, title } : c)));
    await apiFetch(`/conversations/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    }).catch(() => void loadConversations());
  }

  function deleteChat(id: string) {
    setConfirmOpts({
      title: 'Delete chat',
      message: 'Delete this chat and its documents? This cannot be undone.',
      confirmLabel: 'Delete',
      onConfirm: async () => {
        await apiFetch(`/conversations/${id}`, { method: 'DELETE' }).catch(() => {});
        const remaining = conversations.filter((c) => c.id !== id);
        setConversations(remaining);
        if (id === conversationId) {
          if (remaining.length > 0) router.push(`/chat/${remaining[0]!.id}`);
          else {
            const c = await apiFetch<{ id: string }>('/conversations', { method: 'POST' });
            router.push(`/chat/${c.id}`);
          }
        }
      },
    });
  }

  const suggested =
    messages.length === 0
      ? documents.find((d) => d.status === 'ready' && d.suggestedQuestions?.length)
          ?.suggestedQuestions ?? []
      : [];

  return (
    <div className="flex h-screen flex-col bg-neutral-50">
      <Nav />
      <div className="flex min-h-0 flex-1">
        {/* Conversations sidebar */}
        <aside className="hidden w-60 shrink-0 flex-col border-r border-neutral-200 bg-white p-2.5 sm:flex">
          <button
            onClick={newChat}
            className="mb-2 flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-indigo-700"
          >
            <span className="text-base leading-none">+</span> New chat
          </button>
          <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto">
            {conversations.map((c) => (
              <div
                key={c.id}
                className={`group flex items-center rounded-lg transition ${
                  c.id === conversationId ? 'bg-indigo-50' : 'hover:bg-neutral-100'
                }`}
              >
                {editingId === c.id ? (
                  <input
                    autoFocus
                    value={draftTitle}
                    onChange={(e) => setDraftTitle(e.target.value)}
                    onBlur={() => void commitRename(c.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void commitRename(c.id);
                      if (e.key === 'Escape') setEditingId(null);
                    }}
                    className="min-w-0 flex-1 rounded border border-indigo-300 bg-white px-2 py-1.5 text-sm outline-none"
                  />
                ) : (
                  <button
                    onClick={() => router.push(`/chat/${c.id}`)}
                    onDoubleClick={() => startRename(c)}
                    title="Double-click to rename"
                    className={`min-w-0 flex-1 truncate px-2.5 py-2 text-left text-sm ${
                      c.id === conversationId ? 'font-medium text-indigo-900' : 'text-neutral-600'
                    }`}
                  >
                    {c.title}
                  </button>
                )}
                {editingId !== c.id && (
                  <>
                    <button
                      onClick={() => startRename(c)}
                      title="Rename chat"
                      className="shrink-0 rounded px-1.5 py-1 text-neutral-400 opacity-0 transition hover:text-indigo-600 focus:opacity-100 group-hover:opacity-100"
                    >
                      ✎
                    </button>
                    <button
                      onClick={() => void deleteChat(c.id)}
                      title="Delete chat"
                      className="mr-1 shrink-0 rounded px-1.5 py-1 text-neutral-400 opacity-0 transition hover:text-red-600 focus:opacity-100 group-hover:opacity-100"
                    >
                      ✕
                    </button>
                  </>
                )}
              </div>
            ))}
          </div>
        </aside>

        {/* Thread */}
        <main className="flex min-w-0 flex-1 flex-col">
          {/* Document bar */}
          {documents.length > 0 && (
            <DocBar
              documents={documents}
              busy={uploadBusy}
              onAdd={() => addInput.current?.click()}
              onNewVersion={uploadNewVersion}
              onRemove={removeDocument}
              onOpen={(docId, page) =>
                setOpenSource({
                  label: '',
                  documentId: docId,
                  docName: documents.find((d) => d.id === docId)?.name ?? '',
                  versionNo: 0,
                  pageStart: page,
                  pageEnd: page,
                  snippet: '',
                })
              }
            />
          )}
          <input
            ref={addInput}
            type="file"
            accept={ACCEPT}
            multiple
            className="hidden"
            onChange={(e) => void addDocuments(e.target.files)}
          />
          {uploadError && (
            <div className="border-b border-red-100 bg-red-50 px-4 py-2 text-center text-sm text-red-700">
              {uploadError}
            </div>
          )}

          <div
            className="min-h-0 flex-1 overflow-y-auto px-4 py-6"
            onDragOver={(e) => {
              e.preventDefault();
              if (documents.length === 0) setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              if (documents.length === 0) void addDocuments(e.dataTransfer.files);
            }}
          >
            {documents.length === 0 ? (
              <EmptyDropzone
                busy={uploadBusy}
                dragOver={dragOver}
                onPick={() => addInput.current?.click()}
              />
            ) : (
              <div className="mx-auto max-w-2xl space-y-5">
                {messages.length === 0 && (
                  <div className="mt-10 text-center">
                    <p className="text-neutral-400">
                      {hasReadyDoc
                        ? 'Ask a question about your document. Every answer is grounded in it and cites its sources.'
                        : 'Hang tight — your document is being read and indexed.'}
                    </p>
                    {suggested.length > 0 && (
                      <div className="mt-4 flex flex-wrap justify-center gap-2">
                        {suggested.map((q) => (
                          <button
                            key={q}
                            onClick={() => void send(q)}
                            className="rounded-full border border-neutral-300 bg-white px-3 py-1.5 text-xs text-neutral-600 shadow-sm transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700"
                          >
                            {q}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                {messages.map((m) => (
                  <Message key={m.id} message={m} onCite={setOpenSource} />
                ))}
                <div ref={bottomRef} />
              </div>
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void send(input);
            }}
            className="border-t border-neutral-200 bg-white p-3"
          >
            <div className="mx-auto flex max-w-2xl items-center gap-2">
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder={
                  hasReadyDoc
                    ? 'Ask about your document…'
                    : documents.length > 0
                      ? 'Waiting for your document to finish…'
                      : 'Add a document to start'
                }
                disabled={streaming || !hasReadyDoc}
                className="flex-1 rounded-xl border border-neutral-300 px-4 py-2.5 text-sm shadow-sm outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 disabled:bg-neutral-100 disabled:text-neutral-400"
              />
              <button
                type="submit"
                disabled={streaming || !input.trim() || !hasReadyDoc}
                className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-medium text-white shadow-sm transition hover:bg-indigo-700 disabled:opacity-40"
              >
                {streaming ? '…' : 'Send'}
              </button>
            </div>
          </form>
        </main>

        {openSource && <SourcePanel source={openSource} onClose={() => setOpenSource(null)} />}
      </div>
      {confirmOpts && (
        <ConfirmDialog options={confirmOpts} onClose={() => setConfirmOpts(null)} />
      )}
    </div>
  );
}

function DocBar({
  documents,
  busy,
  onAdd,
  onNewVersion,
  onRemove,
  onOpen,
}: {
  documents: DocumentDTO[];
  busy: boolean;
  onAdd: () => void;
  onNewVersion: (docId: string, file: File) => void;
  onRemove: (doc: DocumentDTO) => void;
  onOpen: (docId: string, page: number) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-neutral-200 bg-white px-4 py-2.5">
      {documents.map((doc) => (
        <DocChip
          key={doc.id}
          doc={doc}
          onNewVersion={onNewVersion}
          onRemove={onRemove}
          onOpen={onOpen}
        />
      ))}
      <button
        onClick={onAdd}
        disabled={busy}
        className="flex items-center gap-1 rounded-lg border border-dashed border-neutral-300 px-2.5 py-1.5 text-xs font-medium text-neutral-500 transition hover:border-indigo-400 hover:text-indigo-600 disabled:opacity-50"
      >
        <span className="text-sm leading-none">+</span> {busy ? 'Uploading…' : 'Add document'}
      </button>
    </div>
  );
}

function DocChip({
  doc,
  onNewVersion,
  onRemove,
  onOpen,
}: {
  doc: DocumentDTO;
  onNewVersion: (docId: string, file: File) => void;
  onRemove: (doc: DocumentDTO) => void;
  onOpen: (docId: string, page: number) => void;
}) {
  const verInput = useRef<HTMLInputElement>(null);
  const ready = doc.status === 'ready';
  const failed = doc.status === 'failed';
  const processing = !ready && !failed;

  return (
    <div
      className={`group flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
        failed ? 'border-red-200 bg-red-50' : 'border-neutral-200 bg-neutral-50'
      }`}
    >
      {/* status dot */}
      {processing ? (
        <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-amber-400" />
      ) : failed ? (
        <span className="h-2 w-2 shrink-0 rounded-full bg-red-500" />
      ) : (
        <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
      )}

      <button
        onClick={() => ready && onOpen(doc.id, 1)}
        disabled={!ready}
        className="max-w-[160px] truncate font-medium text-neutral-700 disabled:cursor-default"
        title={doc.name}
      >
        {doc.name}
      </button>
      <span className="text-neutral-400">v{doc.versionNo}</span>

      {doc.injectionFlag && (
        <span
          title="This document contains text that looks like instructions to an AI. It's treated as plain content, never obeyed."
          className="rounded bg-amber-100 px-1 py-0.5 text-[10px] font-medium text-amber-800"
        >
          ⚠
        </span>
      )}

      {processing && (
        <span className="text-neutral-400">
          {STATUS_LABEL[doc.status] ?? doc.status}… {doc.progress}%
        </span>
      )}
      {failed && <span className="text-red-600">{doc.error ?? 'Failed'}</span>}
      {doc.pendingVersion && (
        <span className="text-amber-600">
          v{doc.pendingVersion.versionNo} {STATUS_LABEL[doc.pendingVersion.status]}…
        </span>
      )}

      <input
        ref={verInput}
        type="file"
        accept={ACCEPT}
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onNewVersion(doc.id, f);
          e.target.value = '';
        }}
      />
      <div className="flex items-center gap-1.5 opacity-0 transition group-hover:opacity-100">
        <button
          onClick={() => verInput.current?.click()}
          title="Upload a new version (replaces the old one for answers)"
          className="text-neutral-400 hover:text-indigo-600"
        >
          ↻
        </button>
        <button
          onClick={() => onRemove(doc)}
          title="Delete document"
          className="text-neutral-400 hover:text-red-600"
        >
          ✕
        </button>
      </div>
    </div>
  );
}

function EmptyDropzone({
  busy,
  dragOver,
  onPick,
}: {
  busy: boolean;
  dragOver: boolean;
  onPick: () => void;
}) {
  return (
    <div className="mx-auto flex h-full max-w-xl items-center justify-center">
      <button
        onClick={onPick}
        disabled={busy}
        className={`flex w-full flex-col items-center gap-3 rounded-2xl border-2 border-dashed px-8 py-16 text-center transition ${
          dragOver
            ? 'border-indigo-400 bg-indigo-50'
            : 'border-neutral-300 bg-white hover:border-indigo-300 hover:bg-indigo-50/40'
        }`}
      >
        <div className="grid h-12 w-12 place-items-center rounded-full bg-indigo-100 text-xl text-indigo-600">
          ↑
        </div>
        <div>
          <p className="text-base font-medium text-neutral-800">
            {busy ? 'Uploading…' : 'Upload a document to start this chat'}
          </p>
          <p className="mt-1 text-sm text-neutral-500">
            Drag &amp; drop or click to choose. This document stays in this chat.
          </p>
          <p className="mt-2 text-xs text-neutral-400">TXT · Markdown · PDF · Word (.docx)</p>
        </div>
      </button>
    </div>
  );
}

function Message({
  message,
  onCite,
}: {
  message: MessageDTO;
  onCite: (s: SourceRef) => void;
}) {
  if (message.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl bg-indigo-600 px-4 py-2 text-sm text-white shadow-sm">
          {message.content}
        </div>
      </div>
    );
  }

  const byLabel = new Map((message.sources ?? []).map((s) => [s.label, s]));
  // The summary chips below list distinct documents/pages — several retrieved
  // chunks can share a page (e.g. [S2] and [S4]), which would render identically.
  const uniqueSources = dedupeByDocPage(message.sources ?? []);
  const tone =
    message.status === 'rejected'
      ? 'border-amber-200 bg-amber-50'
      : message.status === 'error'
        ? 'border-red-200 bg-red-50'
        : message.status === 'redacted'
          ? 'border-neutral-200 bg-neutral-100'
          : 'border-neutral-200 bg-white';

  return (
    <div className="flex flex-col gap-2">
      <div className={`max-w-[90%] rounded-2xl border px-4 py-3 text-sm shadow-sm ${tone}`}>
        <div className="whitespace-pre-wrap leading-relaxed text-neutral-800">
          {renderWithCitations(message.content || '…', byLabel, onCite)}
        </div>
      </div>
      {uniqueSources.length > 0 && (
        <div className="flex max-w-[90%] flex-wrap gap-1.5">
          {uniqueSources.map((s) => (
            <button
              key={`${s.documentId}:${s.pageStart}`}
              onClick={() => onCite(s)}
              className="rounded-md border border-neutral-300 bg-white px-2 py-0.5 text-xs text-neutral-600 shadow-sm transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700"
            >
              {s.docName} p.{s.pageStart}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Collapse sources to one entry per document+page, keeping the first seen. */
function dedupeByDocPage(sources: SourceRef[]): SourceRef[] {
  const seen = new Set<string>();
  const out: SourceRef[] = [];
  for (const s of sources) {
    const key = `${s.documentId}:${s.pageStart}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}

/** Render answer text, turning [S#] markers into clickable chips. */
function renderWithCitations(
  content: string,
  byLabel: Map<string, SourceRef>,
  onCite: (s: SourceRef) => void,
) {
  const parts = content.split(/(\[S\d+\])/g);
  return parts.map((part, i) => {
    const m = /^\[(S\d+)\]$/.exec(part);
    if (m) {
      const src = byLabel.get(m[1]!);
      if (src) {
        return (
          <button
            key={i}
            onClick={() => onCite(src)}
            className="mx-0.5 rounded bg-indigo-100 px-1 align-baseline text-[11px] font-medium text-indigo-700 hover:bg-indigo-200"
            title={`${src.docName} p.${src.pageStart}`}
          >
            {m[1]}
          </button>
        );
      }
    }
    return <span key={i}>{part}</span>;
  });
}

function SourcePanel({ source, onClose }: { source: SourceRef; onClose: () => void }) {
  const [pageText, setPageText] = useState<string | null>(null);

  // When opened from a document chip there's no snippet — load the page directly.
  useEffect(() => {
    if (!source.snippet) void openPage();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  async function openPage() {
    const res = await apiFetch<{ pageNo: number; text: string }>(
      `/documents/${source.documentId}/pages/${source.pageStart}`,
    ).catch(() => null);
    setPageText(res?.text ?? 'Could not load this page.');
  }

  return (
    <aside className="flex w-80 shrink-0 flex-col border-l border-neutral-200 bg-white">
      <div className="flex items-center justify-between border-b border-neutral-200 px-4 py-2.5">
        <span className="text-sm font-medium">Source</span>
        <button onClick={onClose} className="text-neutral-400 hover:text-neutral-700">
          ✕
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-sm">
        <div className="text-xs text-neutral-500">
          {source.docName}
          {source.versionNo ? ` · v${source.versionNo}` : ''} · p.{source.pageStart}
          {source.pageEnd !== source.pageStart ? `–${source.pageEnd}` : ''}
        </div>
        {source.snippet && (
          <p className="mt-2 whitespace-pre-wrap rounded-md bg-neutral-50 p-3 text-neutral-700 ring-1 ring-neutral-200">
            {source.snippet}
          </p>
        )}
        {pageText === null ? (
          source.snippet ? (
            <button
              onClick={openPage}
              className="mt-3 text-xs font-medium text-indigo-600 underline hover:text-indigo-800"
            >
              Open full page
            </button>
          ) : (
            <p className="mt-3 text-xs text-neutral-400">Loading page…</p>
          )
        ) : (
          <div className="mt-3">
            <div className="text-xs font-medium text-neutral-500">Page {source.pageStart}</div>
            <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-neutral-600">
              {source.snippet ? highlight(pageText, source.snippet) : pageText}
            </p>
          </div>
        )}
      </div>
    </aside>
  );
}

/** Highlight the cited snippet within the full page text, if present. */
function highlight(text: string, snippet: string) {
  const probe = snippet.slice(0, 60);
  const idx = probe ? text.indexOf(probe) : -1;
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <mark className="bg-yellow-200">{text.slice(idx, idx + snippet.length)}</mark>
      {text.slice(idx + snippet.length)}
    </>
  );
}
