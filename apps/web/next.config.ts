import type { NextConfig } from 'next';

// The browser always talks to the Next.js origin; /api/* is rewritten to the
// Express API. This keeps the auth cookie first-party (same-origin) in prod,
// so SameSite=Lax works without any cross-site cookie relaxation (LLD §3).
const API_URL = process.env.API_URL ?? 'http://localhost:4000';

const nextConfig: NextConfig = {
  output: 'standalone',
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${API_URL}/api/:path*` }];
  },
};

export default nextConfig;
