import type { ChatSSEEvent, SendMessageInput } from '@docchat/shared';

/**
 * POST a chat message and consume the SSE stream. EventSource can't POST, so we
 * read the fetch body as a stream and parse `data:` lines ourselves. A preflight
 * error (non-stream JSON) is surfaced as a synthetic `error` event.
 */
export async function streamChat(
  conversationId: string,
  body: SendMessageInput,
  onEvent: (e: ChatSSEEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`/api/conversations/${conversationId}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(body),
    signal,
  });

  const isStream = res.headers.get('content-type')?.includes('text/event-stream');
  if (!res.ok || !res.body || !isStream) {
    let code = 'internal';
    let message = 'Request failed.';
    try {
      const j = await res.json();
      code = j?.error?.code ?? code;
      message = j?.error?.message ?? message;
    } catch {
      /* ignore */
    }
    onEvent({ type: 'error', code: code as never, message });
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const dataLine = block.split('\n').find((l) => l.startsWith('data:'));
      if (!dataLine) continue;
      try {
        onEvent(JSON.parse(dataLine.slice(5).trim()) as ChatSSEEvent);
      } catch {
        /* ignore malformed */
      }
    }
  }
}
