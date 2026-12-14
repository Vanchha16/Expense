const backend = URL.parse(process.env.EXPENSE_API_ORIGIN || '');
if (!backend || backend.protocol !== 'https:' ||
    backend.username || backend.password || backend.pathname !== '/' || backend.search || backend.hash) {
  throw new Error('Set EXPENSE_API_ORIGIN to the HTTPS origin of the running Expense server, without a path.');
}

export const config = {
  framework: 'vite',
  installCommand: 'npm ci --include=dev',
  buildCommand: 'npm run build',
  outputDirectory: 'dist',
  headers: [
    { source: '/api/:path*', headers: [{ key: 'Cache-Control', value: 'no-store' }] },
  ],
  rewrites: [
    { source: '/api/:path*', destination: `${backend.origin}/api/:path*` },
    { source: '/telegram/webhook', destination: `${backend.origin}/telegram/webhook` },
  ],
};
