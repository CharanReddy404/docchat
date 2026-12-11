import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'DocChat — chat with your documents',
  description: 'Grounded, cited answers from your own documents.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
