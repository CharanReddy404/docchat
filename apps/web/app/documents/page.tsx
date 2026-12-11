'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { MeDTO } from '@docchat/shared';
import { apiFetch, ApiError } from '../../lib/api';

export default function DocumentsPage() {
  const router = useRouter();
  const [me, setMe] = useState<MeDTO | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    apiFetch<MeDTO>('/me')
      .then((data) => active && (setMe(data), setLoading(false)))
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) router.replace('/login');
        else setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [router]);

  async function logout() {
    await apiFetch('/auth/logout', { method: 'POST' }).catch(() => {});
    router.replace('/login');
  }

  if (loading) {
    return <main className="grid min-h-screen place-items-center text-neutral-400">Loading…</main>;
  }
  if (!me) {
    return <main className="grid min-h-screen place-items-center text-neutral-400">Redirecting…</main>;
  }

  return (
    <div className="mx-auto max-w-3xl px-6 py-10">
      <header className="flex items-center justify-between border-b border-neutral-200 pb-4">
        <div>
          <h1 className="text-xl font-semibold">Your documents</h1>
          <p className="text-sm text-neutral-500">{me.user.email}</p>
        </div>
        <button
          onClick={logout}
          className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm hover:bg-neutral-100"
        >
          Log out
        </button>
      </header>

      <section className="mt-6 rounded-lg border border-dashed border-neutral-300 p-8 text-center text-neutral-500">
        <p className="font-medium text-neutral-700">Upload and chat are coming next.</p>
        <p className="mt-1 text-sm">
          You&apos;re signed in. {me.usage.uploadsToday}/{me.usage.uploadLimit} uploads and{' '}
          {me.usage.chatsToday}/{me.usage.chatLimit} questions used today.
        </p>
      </section>

      <p className="mt-6 text-xs text-neutral-400">{me.provider.privacyNote}</p>
    </div>
  );
}
