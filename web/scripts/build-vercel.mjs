import { build } from 'vite';

const baseUrl = process.env.EXPENSE_API_BASE_URL || process.env.EXPENSE_API_ORIGIN || '';
const backend = URL.parse(baseUrl);
if (!backend || backend.protocol !== 'https:' || backend.hostname === 'expense-api.invalid' ||
    baseUrl.endsWith('/') || baseUrl !== backend.origin + (backend.pathname === '/' ? '' : backend.pathname)) {
  throw new Error('Set EXPENSE_API_BASE_URL to the HTTPS base URL of the running Expense backend, without a trailing slash.');
}

await build();
