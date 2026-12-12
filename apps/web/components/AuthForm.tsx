'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { apiFetch, ApiError } from '../lib/api';

type Mode = 'login' | 'signup';

const COPY: Record<Mode, { title: string; cta: string; alt: string; altHref: string; altText: string }> = {
  login: {
    title: 'Log in',
    cta: 'Log in',
    alt: "Don't have an account?",
    altHref: '/signup',
    altText: 'Sign up',
  },
  signup: {
    title: 'Create your account',
    cta: 'Sign up',
    alt: 'Already have an account?',
    altHref: '/login',
    altText: 'Log in',
  },
};

export function AuthForm({ mode }: { mode: Mode }) {
  const router = useRouter();
  const copy = COPY[mode];
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (mode === 'signup' && password !== confirm) {
      setError('Passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      await apiFetch(`/auth/${mode}`, {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      router.replace('/chat');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong.');
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-6 px-6">
      <div>
        <Link href="/" className="text-sm text-neutral-500 hover:text-neutral-800">
          ← DocChat
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">{copy.title}</h1>
      </div>

      <form onSubmit={onSubmit} className="flex flex-col gap-4">
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-neutral-700">Email</span>
          <input
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="rounded-md border border-neutral-300 px-3 py-2 outline-none focus:border-neutral-900"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-neutral-700">Password</span>
          <input
            type="password"
            required
            minLength={mode === 'signup' ? 10 : undefined}
            autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="rounded-md border border-neutral-300 px-3 py-2 outline-none focus:border-neutral-900"
          />
          {mode === 'signup' && (
            <span className="text-xs text-neutral-400">At least 10 characters.</span>
          )}
        </label>
        {mode === 'signup' && (
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-neutral-700">Confirm password</span>
            <input
              type="password"
              required
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              className="rounded-md border border-neutral-300 px-3 py-2 outline-none focus:border-neutral-900"
            />
          </label>
        )}

        {error && (
          <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={busy}
          className="rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-700 disabled:opacity-50"
        >
          {busy ? 'Please wait…' : copy.cta}
        </button>
      </form>

      <p className="text-sm text-neutral-500">
        {copy.alt}{' '}
        <Link href={copy.altHref} className="font-medium text-neutral-900 hover:underline">
          {copy.altText}
        </Link>
      </p>
    </main>
  );
}
