import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  serverExternalPackages: ['@electric-sql/pglite', 'pg', 'nodemailer'],
  poweredByHeader: false,
  ...(process.env.MASTER_REVIEW_DEMO === 'true' ? { devIndicators: false as const } : {}),
  // Hosted requests use the PostgreSQL configured explicitly in DATABASE_URL.
  // Local database files and binaries for other operating systems never ship.
  ...(process.env.NETLIFY==='true' ? {outputFileTracingExcludes:{'/*':[
    './data/**/*','./.env*','./node_modules/@electric-sql/pglite/**/*',
    './node_modules/@img/**/*','./node_modules/sharp/**/*',
  ]}} : {}),
  async headers() {
    return [{ source: '/:path*', headers: [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'Referrer-Policy', value: 'same-origin' },
      { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
    ] }];
  },
};

export default nextConfig;
