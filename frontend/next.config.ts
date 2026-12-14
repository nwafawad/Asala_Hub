import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  output: 'standalone',
  async headers() {
    // Ordinary browser cache only. Keep decorative art out of the offline shell.
    return [{
      source: '/landing/:path*',
      headers: [{ key: 'Cache-Control', value: 'public, max-age=86400' }],
    }];
  },
};

export default nextConfig;
