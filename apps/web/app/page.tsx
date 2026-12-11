import Link from 'next/link';

export default function Home() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center gap-6 px-6">
      <div>
        <h1 className="text-4xl font-semibold tracking-tight">DocChat</h1>
        <p className="mt-3 text-lg text-neutral-600">
          Upload your documents and ask questions in plain language. Every answer is grounded
          in your files and shows where it came from — or says it doesn&apos;t know.
        </p>
      </div>
      <div className="flex gap-3">
        <Link
          href="/signup"
          className="rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-700"
        >
          Get started
        </Link>
        <Link
          href="/login"
          className="rounded-md border border-neutral-300 px-4 py-2 text-sm font-medium hover:bg-neutral-100"
        >
          Log in
        </Link>
      </div>
      <p className="text-xs text-neutral-400">
        Scaffold in progress — auth, upload and chat land in the next steps.
      </p>
    </main>
  );
}
