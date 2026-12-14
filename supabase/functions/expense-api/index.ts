import { Buffer } from 'node:buffer';
import type { IncomingMessage, ServerResponse } from 'node:http';
import postgres from 'npm:postgres@3.4.9';
import serverless from 'npm:serverless-http@4.0.0';
import { createApp, sameSecret } from '../../../server/src/app.js';
import { BACKUP_LIMIT } from '../../../server/src/backup.js';
import { postgresDriver } from '../../../server/src/database-driver.js';
import { createSqlRepo } from '../../../server/src/repo.js';
import { createScheduler } from '../../../server/src/scheduler.js';
import { TelegramBot } from '../../../server/src/telegram.js';

const dbUrl = Deno.env.get('SUPABASE_DB_URL');
const appToken = Deno.env.get('APP_TOKEN') || '';
const cronSecret = Deno.env.get('EXPENSE_CRON_SECRET') || '';
if (!dbUrl || appToken.length < 12 || cronSecret.length < 24) {
  throw new Error('The Expense database, access code, and cron secret must be configured.');
}

const tz = Deno.env.get('APP_TZ') || 'Asia/Phnom_Penh';
const telegram = {
  token: Deno.env.get('TELEGRAM_BOT_TOKEN') || '',
  chatIds: (Deno.env.get('TELEGRAM_CHAT_ID') || '').split(',').map((chat) => chat.trim()).filter(Boolean),
  webhookSecret: Deno.env.get('TELEGRAM_WEBHOOK_SECRET') || '',
  mode: 'off',
};
if (telegram.token && telegram.webhookSecret) telegram.mode = 'webhook';
const makeBot = (store: ReturnType<typeof createSqlRepo>) => telegram.mode === 'webhook'
  ? new TelegramBot({ token: telegram.token, chatIds: telegram.chatIds, tz, repo: store })
  : null;
const config = { appToken, tz, ingestToken: Deno.env.get('INGEST_TOKEN') || '', telegram };
const runtime = globalThis as typeof globalThis & { EdgeRuntime?: { waitUntil(task: Promise<unknown>): void } };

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

async function tick(sql: ReturnType<typeof postgres>) {
  return sql.begin(async (tx) => {
    const [lock] = await tx`SELECT pg_try_advisory_xact_lock(663099164) AS acquired`;
    if (!lock?.acquired) return json({ ok: true, skipped: true });
    const store = createSqlRepo(postgresDriver(tx));
    const scheduler = createScheduler({ repo: store, bot: makeBot(store), tz });
    await scheduler.tick();
    return json({ ok: true });
  });
}

interface GatewayResponse {
  headers?: Record<string, string>;
  statusCode: number;
  body?: string;
  isBase64Encoded?: boolean;
}

Deno.serve(async (request) => {
  const url = new URL(request.url);
  const path = routePath(url.pathname);
  if (path === '/internal/tick' && (request.method !== 'POST' || !sameSecret(request.headers.get('x-expense-cron-secret'), cronSecret))) {
    return json({ error: 'Not found' }, 404);
  }

  // Supabase can suspend an isolate between requests. Close its database connection
  // after the current request and any accepted webhook work have finished.
  const sql = postgres(dbUrl, { max: 1, prepare: false, ssl: 'require', connect_timeout: 8 });
  const repo = createSqlRepo(postgresDriver(sql));
  let background: Promise<unknown> | undefined;
  try {
    if (path === '/internal/tick') {
      return await tick(sql);
    }
    if (path === '/api/health' && request.method === 'GET') {
      await repo.getSettings();
      return json({ ok: true });
    }

    const limit = path === '/api/backup/restore' ? BACKUP_LIMIT : 100 * 1024;
    if (Number(request.headers.get('content-length')) > limit) {
      return json({ error: 'Request body too large' }, 413);
    }
    const body = await readBody(request, limit);
    const app = createApp({ repo, config, bot: makeBot(repo), waitUntil: (task) => { background = task; } });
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
    const headers = new Headers(response.headers);
    headers.set('Cache-Control', 'no-store');
    headers.delete('transfer-encoding');
    headers.delete('connection');
    const noBody = request.method === 'HEAD' || [204, 205, 304].includes(response.statusCode);
    const content = noBody ? null : response.isBase64Encoded
      ? Uint8Array.from(Buffer.from(response.body || '', 'base64'))
      : response.body;
    return new Response(content, { status: response.statusCode, headers });
  } catch (error) {
    if (error instanceof RangeError && error.message === 'Request body too large') {
      return json({ error: error.message }, 413);
    }
    console.error('Expense request failed', error instanceof Error ? error.name : 'UnknownError');
    return json({ error: 'Expense service is unavailable' }, 503);
  } finally {
    const close = (background ?? Promise.resolve()).finally(() => sql.end({ timeout: 2 }));
    if (background && runtime.EdgeRuntime) runtime.EdgeRuntime.waitUntil(close);
    else await close;
  }
});
