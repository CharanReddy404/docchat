'use client';

import { useEffect, useState } from 'react';

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel: string;
  /** 'danger' (default) renders a red confirm button; 'default' a neutral one. */
  tone?: 'danger' | 'default';
  onConfirm: () => void | Promise<void>;
}

/** A styled, in-app replacement for window.confirm for destructive actions. */
export function ConfirmDialog({
  options,
  onClose,
}: {
  options: ConfirmOptions;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape' && !busy) onClose();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  async function confirm() {
    setBusy(true);
    try {
      await options.onConfirm();
      onClose();
    } catch {
      setBusy(false);
    }
  }

  const confirmClass =
    options.tone === 'default'
      ? 'bg-neutral-900 hover:bg-neutral-700'
      : 'bg-red-600 hover:bg-red-700';

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4"
      onClick={() => !busy && onClose()}
    >
      <div
        className="w-full max-w-sm rounded-xl border border-neutral-200 bg-white p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        <h2 className="text-lg font-semibold tracking-tight">{options.title}</h2>
        <p className="mt-2 text-sm text-neutral-600">{options.message}</p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            onClick={onClose}
            disabled={busy}
            className="rounded-md px-4 py-2 text-sm text-neutral-600 hover:bg-neutral-100 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            onClick={confirm}
            disabled={busy}
            className={`rounded-md px-4 py-2 text-sm font-medium text-white disabled:opacity-50 ${confirmClass}`}
          >
            {busy ? 'Working…' : options.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
