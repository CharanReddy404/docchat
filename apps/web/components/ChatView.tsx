'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { MessageDTO, SourceRef, ConversationDTO } from '@docchat/shared';
import { apiFetch, ApiError } from '../lib/api';
import { streamChat } from '../lib/sse';
import { Nav } from './Nav';

interface ConvoSummary {
  id: string;
  title: string;
  updatedAt: string;
}

const LIVE_ID = '__live__';

export function ChatView({ conversationId }: { conversationId: string }) {
  const router = useRouter();
  const [conversations, setConversations] = useState<ConvoSummary[]>([]);
  const [messages, setMessages] = useState<MessageDTO[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [openSource, setOpenSource] = useState<SourceRef | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const loadConversations = useCallback(async () => {
    const res = await apiFetch<{ conversations: ConvoSummary[] }>('/conversations');
    setConversations(res.conversations);
  }, []);

  useEffect(() => {
    apiFetch<ConversationDTO>(`/conversations/${conversationId}`)
      .then((c) => setMessages(c.messages))
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) router.replace('/login');
      });
    void loadConversations();
  }, [conversationId, loadConversations, router]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const send = useCallback(
    async (text: string) => {
      const q = text.trim();
      if (!q || streaming) return;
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
    [conversationId, streaming, loadConversations],
  );

  // Seed a question handed over from the documents page.
  useEffect(() => {
    const seed = sessionStorage.getItem('docchat:seed');
    if (seed) {
      sessionStorage.removeItem('docchat:seed');
      void send(seed);
    }
    // run once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function newChat() {
    const c = await apiFetch<{ id: string }>('/conversations', { method: 'POST' });
    router.push(`/chat/${c.id}`);
  }

  return (
    <div className="flex h-screen flex-col">
      <Nav />
      <div className="flex min-h-0 flex-1">
        {/* Conversations sidebar */}
        <aside className="hidden w-56 shrink-0 flex-col border-r border-neutral-200 p-2 sm:flex">
          <button
            onClick={newChat}
            className="mb-2 rounded-md border border-neutral-300 px-3 py-1.5 text-sm hover:bg-neutral-100"
          >
            + New chat
          </button>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {conversations.map((c) => (
              <button
                key={c.id}
                onClick={() => router.push(`/chat/${c.id}`)}
                className={`block w-full truncate rounded px-2 py-1.5 text-left text-sm ${
                  c.id === conversationId ? 'bg-neutral-100 font-medium' : 'hover:bg-neutral-50'
                }`}
              >
                {c.title}
              </button>
            ))}
          </div>
        </aside>

        {/* Thread */}
        <main className="flex min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6">
            <div className="mx-auto max-w-2xl space-y-5">
              {messages.length === 0 && (
                <p className="mt-10 text-center text-neutral-400">
                  Ask a question about your documents. Answers are grounded in your files and cite
                  their sources.
                </p>
              )}
              {messages.map((m) => (
                <Message key={m.id} message={m} onCite={setOpenSource} />
              ))}
              <div ref={bottomRef} />
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void send(input);
            }}
            className="border-t border-neutral-200 p-3"
          >
            <div className="mx-auto flex max-w-2xl gap-2">
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Ask about your documents…"
                disabled={streaming}
                className="flex-1 rounded-md border border-neutral-300 px-3 py-2 text-sm outline-none focus:border-neutral-900 disabled:bg-neutral-50"
              />
              <button
                type="submit"
                disabled={streaming || !input.trim()}
                className="rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-700 disabled:opacity-50"
              >
                {streaming ? '…' : 'Send'}
              </button>
            </div>
          </form>
        </main>

        {openSource && <SourcePanel source={openSource} onClose={() => setOpenSource(null)} />}
      </div>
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
        <div className="max-w-[85%] rounded-2xl bg-neutral-900 px-4 py-2 text-sm text-white">
          {message.content}
        </div>
      </div>
    );
  }

  const byLabel = new Map((message.sources ?? []).map((s) => [s.label, s]));
  const tone =
    message.status === 'rejected'
      ? 'border-amber-200 bg-amber-50'
      : message.status === 'error'
        ? 'border-red-200 bg-red-50'
        : 'border-neutral-200 bg-white';

  return (
    <div className="flex flex-col gap-2">
      <div className={`max-w-[90%] rounded-2xl border px-4 py-3 text-sm ${tone}`}>
        <div className="whitespace-pre-wrap leading-relaxed text-neutral-800">
          {renderWithCitations(message.content || '…', byLabel, onCite)}
        </div>
      </div>
      {message.sources && message.sources.length > 0 && (
        <div className="flex max-w-[90%] flex-wrap gap-1.5">
          {message.sources.map((s) => (
            <button
              key={s.label}
              onClick={() => onCite(s)}
              className="rounded-md border border-neutral-300 bg-white px-2 py-0.5 text-xs text-neutral-600 hover:bg-neutral-100"
            >
              {s.docName} p.{s.pageStart}
            </button>
          ))}
        </div>
      )}
    </div>
  );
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
            className="mx-0.5 rounded bg-neutral-200 px-1 align-baseline text-[11px] font-medium text-neutral-700 hover:bg-neutral-300"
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

  async function openPage() {
    const res = await apiFetch<{ pageNo: number; text: string }>(
      `/documents/${source.documentId}/pages/${source.pageStart}`,
    ).catch(() => null);
    setPageText(res?.text ?? 'Could not load this page.');
  }

  return (
    <aside className="flex w-80 shrink-0 flex-col border-l border-neutral-200 bg-neutral-50">
      <div className="flex items-center justify-between border-b border-neutral-200 px-4 py-2">
        <span className="text-sm font-medium">Source</span>
        <button onClick={onClose} className="text-neutral-400 hover:text-neutral-700">
          ✕
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-sm">
        <div className="text-xs text-neutral-500">
          {source.docName} · v{source.versionNo} · p.{source.pageStart}
          {source.pageEnd !== source.pageStart ? `–${source.pageEnd}` : ''}
        </div>
        <p className="mt-2 whitespace-pre-wrap rounded-md bg-white p-3 text-neutral-700 ring-1 ring-neutral-200">
          {source.snippet}
        </p>
        {pageText === null ? (
          <button
            onClick={openPage}
            className="mt-3 text-xs font-medium text-neutral-700 underline hover:text-neutral-900"
          >
            Open full page
          </button>
        ) : (
          <div className="mt-3">
            <div className="text-xs font-medium text-neutral-500">Page {source.pageStart}</div>
            <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-neutral-600">
              {highlight(pageText, source.snippet)}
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
