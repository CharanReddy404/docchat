'use client';

import Link from 'next/link';
import { AccountMenu } from './AccountMenu';

export function Nav() {
  return (
    <nav className="flex items-center justify-between border-b border-neutral-200 bg-white px-4 py-2.5">
      <Link href="/chat" className="flex items-center gap-2 font-semibold text-neutral-900">
        <span className="grid h-6 w-6 place-items-center rounded-md bg-indigo-600 text-xs text-white">
          D
        </span>
        DocChat
      </Link>
      <AccountMenu />
    </nav>
  );
}
