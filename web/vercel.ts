import { routes, type VercelConfig } from '@vercel/config/v1';

const backendBaseUrl = process.env.EXPENSE_API_BASE_URL || process.env.EXPENSE_API_ORIGIN || 'https://expense-api.invalid';

export const config: VercelConfig = {
  framework: 'vite',
  installCommand: 'npm ci --include=dev',
  buildCommand: 'node scripts/build-vercel.mjs',
  outputDirectory: 'dist',
  headers: [
    { source: '/api/:path*', headers: [{ key: 'Cache-Control', value: 'no-store' }] },
  ],
  rewrites: [
    routes.rewrite('/api/:path*', `${backendBaseUrl}/api/:path*`),
    routes.rewrite('/telegram/webhook', `${backendBaseUrl}/telegram/webhook`),
  ],
};
