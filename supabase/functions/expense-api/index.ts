import { Buffer } from 'node:buffer';
import type { IncomingMessage, ServerResponse } from 'node:http';
import postgres from 'npm:postgres@3.4.9';
import serverless from 'npm:serverless-http@4.0.0';
import { createApp, sameSecret } from '../../../server/src/app.js';
import { BACKUP_LIMIT } from '../../../server/src/backup.js';
import { postgresDriver } from '../../../server/src/database-driver.js';
import { createSqlRepo } from '../../../server/src/repo.js';
import { createScheduler } from '../../../server/src/scheduler.js';
import { TelegramBot, DEFAULT_LIMITS } from '../../../server/src/telegram.js';

const dbUrl = Deno.env.get('SUPABASE_DB_URL');
const appToken = Deno.env.get('APP_TOKEN') || '';
const cronSecret = Deno.env.get('EXPENSE_CRON_SECRET') || '';
const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
const publicKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
if (!dbUrl || appToken.length < 12 || cronSecret.length < 24) {
  throw new Error('The Expense database, access code, and cron secret must be configured.');
}

// The region of the Expense database (Supabase project Expense).
const HOME_REGION = 'ap-southeast-1';
const tz = Deno.env.get('APP_TZ') || 'Asia/Phnom_Penh';
const telegram = {
  token: Deno.env.get('TELEGRAM_BOT_TOKEN') || '',
  chatIds: (Deno.env.get('TELEGRAM_CHAT_ID') || '').split(',').map((chat) => chat.trim()).filter(Boolean),
  webhookSecret: Deno.env.get('TELEGRAM_WEBHOOK_SECRET') || '',
  mode: 'off',
};
if (telegram.token && telegram.webhookSecret) telegram.mode = 'webhook';
const makeBot = (store: ReturnType<typeof createSqlRepo>) => telegram.mode === 'webhook'
  ? new TelegramBot({ token: telegram.token, chatIds: telegram.chatIds, tz, repo: store, limits: DEFAULT_LIMITS })
  : null;
const ingestToken = Deno.env.get('INGEST_TOKEN') || '';
const usernameDomain = 'expense-login.example.com';
type Transaction = postgres.TransactionSql;

function routePath(pathname: string): string {
  return pathname.replace(/^\/(?:functions\/v1\/)?expense-api(?=\/|$)/, '') || '/';
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

async function readBody(request: Request, limit: number): Promise<Buffer | null> {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new RangeError('Request body too large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

async function setAccount(tx: Transaction, id: string) {
  // Normal requests and cron writers use the same per-account lock. This keeps
  // backup restore atomic with changes coming from another device or automation.
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 663099167))`;
  await tx`SELECT set_config('expense.account_id', ${id}, true)`;
  await tx`SET LOCAL ROLE expense_member`;
}

async function tick(tx: Transaction, owner: string | undefined) {
  const [lock] = await tx`SELECT pg_try_advisory_xact_lock(663099164) AS acquired`;
  if (!lock?.acquired) return json({ ok: true, skipped: true });
  if (!owner) {
    await tx`SELECT pg_advisory_xact_lock(663099166)`;
    const repo = createSqlRepo(postgresDriver(tx));
    await createScheduler({ repo, bot: makeBot(repo), tz }).tick();
  } else {
    const accounts = await tx<{ account_id: string }[]>`SELECT DISTINCT account_id FROM expense_accounts.recurring UNION SELECT ${owner}::uuid`;
    for (const { account_id: id } of accounts) {
      await tx.savepoint(async (scoped) => {
        await setAccount(scoped, id);
        const repo = createSqlRepo(postgresDriver(scoped, true));
        await createScheduler({ repo, bot: id === owner ? makeBot(repo) : null, tz }).tick();
        await scoped`RESET ROLE`;
      });
    }
  }
  return json({ ok: true });
}

interface GatewayResponse {
  headers?: Record<string, string>;
  statusCode: number;
  body?: string;
  isBase64Encoded?: boolean;
}

async function authenticatedAccount(token: string) {
  if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token) || !supabaseUrl || !publicKey) return null;
  const result = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: { apikey: publicKey, Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(8000),
  });
  if ([400, 401, 403, 422].includes(result.status)) return null;
  if (!result.ok) throw new Error('Supabase Auth could not verify the session');
  const user = await result.json();
  return user.role === 'authenticated' && user.email_confirmed_at && user.email?.endsWith(`@${usernameDomain}`)
    ? String(user.id) : null;
}

async function dispatch(tx: Transaction, request: Request, url: URL, path: string, body: Buffer | null) {
  await tx`SELECT pg_advisory_xact_lock_shared(663099165)`;
  const [configuration] = await tx<{ owner_id: string }[]>`SELECT owner_id FROM expense_accounts.configuration`;
  const owner = configuration?.owner_id;
  if (path === '/internal/tick') return await tick(tx, owner);

  if (path === '/api/auth/config' && request.method === 'GET') {
    if (!owner) return json({ mode: 'code' });
    if (!supabaseUrl || !publicKey) throw new Error('Supabase Auth project configuration is missing');
    return json({ mode: 'account', url: supabaseUrl, publicKey, usernameDomain });
  }

  if (path === '/api/health' && request.method === 'GET') {
    const settings = owner ? tx`SELECT 1 FROM expense_accounts.settings LIMIT 1` : tx`SELECT 1 FROM expense_private.settings LIMIT 1`;
    await settings;
    return json({ ok: true });
  }

  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  let accountId: string | null = null;
  if (owner) {
    const isIngest = path === '/api/ingest' && request.method === 'POST';
    const isTelegram = path === '/telegram/webhook' && request.method === 'POST';
    if (isTelegram) {
      if (telegram.mode !== 'webhook' || !sameSecret(request.headers.get('x-telegram-bot-api-secret-token'), telegram.webhookSecret)) {
        return json({ error: 'Not found' }, 404);
      }
      accountId = owner;
    } else if (isIngest && sameSecret(request.headers.get('x-ingest-token') || url.searchParams.get('token') || token, ingestToken)) {
      accountId = owner;
    } else {
      accountId = await authenticatedAccount(token);
      if (!accountId) return json({ error: 'Sign in to your Expense account' }, 401);
    }
    await setAccount(tx, accountId);
  } else {
    await tx`SELECT pg_advisory_xact_lock(663099166)`;
  }

  const repo = createSqlRepo(postgresDriver(tx, !!accountId));
  const integrations = !owner || accountId === owner;
  const config = {
    appToken: owner ? (token || crypto.randomUUID()) : appToken,
    tz,
    ingestToken: integrations ? ingestToken : '',
    telegram: integrations ? telegram : { mode: 'off' },
  };
  let background: Promise<unknown> | undefined;
  const app = createApp({ repo, config, bot: integrations ? makeBot(repo) : null, waitUntil: (task) => { background = task; } });
  const invoke = serverless((req: IncomingMessage, res: ServerResponse) => {
    const end = res.end;
    res.end = (...args: unknown[]) => {
      const result = Reflect.apply(end, res, args);
      // The adapter's in-memory socket writes synchronously. Deno can omit its
      // finish event for asynchronous Express handlers, so notify the adapter here.
      res.emit('end');
      return result;
    };
    app(req, res);
  });
  const response = await invoke({
    version: '2.0',
    rawPath: path,
    rawQueryString: url.search.slice(1),
    headers: Object.fromEntries(request.headers),
    requestContext: {
      http: { method: request.method, path, sourceIp: '127.0.0.1' },
    },
    body: body?.toString('base64'),
    isBase64Encoded: !!body,
  }, {}) as GatewayResponse;
  await background;
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'no-store');
  headers.delete('transfer-encoding');
  headers.delete('connection');
  const noBody = request.method === 'HEAD' || [204, 205, 304].includes(response.statusCode);
  const content = noBody ? null : response.isBase64Encoded
    ? Uint8Array.from(Buffer.from(response.body || '', 'base64'))
    : response.body;
  return new Response(content, { status: response.statusCode, headers });
}

Deno.serve(async (request) => {
  const url = new URL(request.url);
  const path = routePath(url.pathname);
  if (path === '/internal/tick' && (request.method !== 'POST' || !sameSecret(request.headers.get('x-expense-cron-secret'), cronSecret))) {
    return json({ error: 'Not found' }, 404);
  }

  // Telegram calls from abroad, so Supabase may start this function far from the database (3-4 s per
  // request instead of 0.5 s). Hand those calls to the copy that runs next to the database.
  if (path === '/telegram/webhook' && request.method === 'POST' && supabaseUrl
    && !url.searchParams.has('forceFunctionRegion') && Deno.env.get('SB_REGION') !== HOME_REGION) {
    try {
      const headers = new Headers();
      for (const name of ['content-type', 'x-telegram-bot-api-secret-token']) {
        const value = request.headers.get(name);
        if (value) headers.set(name, value);
      }
      const relayed = await fetch(`${supabaseUrl}/functions/v1/expense-api/telegram/webhook?forceFunctionRegion=${HOME_REGION}`, {
        method: 'POST', headers, body: await request.arrayBuffer(), signal: AbortSignal.timeout(25000),
      });
      return new Response(relayed.body, { status: relayed.status, headers: { 'Cache-Control': 'no-store' } });
    } catch {
      // Fall through and handle the update here, slower but never lost.
    }
  }

  const sql = postgres(dbUrl, { max: 1, prepare: false, ssl: 'require', connect_timeout: 8 });
  try {
    const limit = path === '/api/backup/restore' ? BACKUP_LIMIT : 100 * 1024;
    if (Number(request.headers.get('content-length')) > limit) return json({ error: 'Request body too large' }, 413);
    const body = await readBody(request, limit);
    return await sql.begin((tx) => dispatch(tx, request, url, path, body));
  } catch (error) {
    if (error instanceof RangeError && error.message === 'Request body too large') {
      return json({ error: error.message }, 413);
    }
    console.error('Expense request failed', error instanceof Error ? error.name : 'UnknownError');
    return json({ error: 'Expense service is unavailable' }, 503);
  } finally {
    await sql.end({ timeout: 2 });
  }
});
