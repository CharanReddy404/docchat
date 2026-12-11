'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch, ApiError } from '../../lib/api';

/**
 * Entry point for /chat: open the most recent conversation, or create one if the
 * user has none. Avoids spawning an empty conversation on every visit.
 */
export default function ChatIndexPage() {
  const router = useRouter();

  useEffect(() => {
    (async () => {
      try {
        const { conversations } = await apiFetch<{
          conversations: { id: string }[];
        }>('/conversations');
        if (conversations.length > 0) {
          router.replace(`/chat/${conversations[0]!.id}`);
        } else {
          const c = await apiFetch<{ id: string }>('/conversations', { method: 'POST' });
          router.replace(`/chat/${c.id}`);
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) router.replace('/login');
      }
    })();
  }, [router]);

  return <main className="grid min-h-screen place-items-center text-neutral-400">Loading…</main>;
}
