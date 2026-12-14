const backendOrigin = process.env.EXPENSE_API_ORIGIN || 'https://expense-api.invalid';

export const config = {
  framework: 'vite',
  installCommand: 'npm ci --include=dev',
  buildCommand: 'node scripts/build-vercel.mjs',
  outputDirectory: 'dist',
  headers: [
    { source: '/api/:path*', headers: [{ key: 'Cache-Control', value: 'no-store' }] },
  ],
  rewrites: [
    { source: '/api/:path*', destination: `${backendOrigin}/api/:path*` },
    { source: '/telegram/webhook', destination: `${backendOrigin}/telegram/webhook` },
  ],
};
