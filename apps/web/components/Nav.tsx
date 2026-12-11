'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { apiFetch } from '../lib/api';

export function Nav() {
  const pathname = usePathname();
  const router = useRouter();

  async function logout() {
    await apiFetch('/auth/logout', { method: 'POST' }).catch(() => {});
    router.replace('/login');
  }

  const link = (href: string, label: string) => {
    const active = pathname === href || pathname.startsWith(`${href}/`);
    return (
      <Link
        href={href}
        className={`rounded-md px-3 py-1.5 text-sm ${
          active ? 'bg-neutral-900 text-white' : 'text-neutral-600 hover:bg-neutral-100'
        }`}
      >
        {label}
      </Link>
    );
  };

  return (
    <nav className="flex items-center justify-between border-b border-neutral-200 px-4 py-2">
      <div className="flex items-center gap-2">
        <Link href="/documents" className="mr-2 font-semibold">
          DocChat
        </Link>
        {link('/documents', 'Documents')}
        {link('/chat', 'Chat')}
      </div>
      <button onClick={logout} className="text-sm text-neutral-500 hover:text-neutral-900">
        Log out
      </button>
    </nav>
  );
}
