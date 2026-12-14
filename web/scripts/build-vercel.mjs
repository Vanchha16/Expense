import { build } from 'vite';

const origin = process.env.EXPENSE_API_ORIGIN;
const backend = URL.parse(origin || '');
if (!backend || backend.protocol !== 'https:' || backend.origin !== origin || backend.hostname === 'expense-api.invalid') {
  throw new Error('Set EXPENSE_API_ORIGIN to the HTTPS origin of the running Expense server, without a path or trailing slash.');
}

await build();
