// The server's API routes, answered inside the page (preview mode). Uses the server's own modules
// for reading alerts, repeat payments and the summary, so the preview behaves like the real app.
import { createStore } from './store.js';
import { ValidationError } from '@server/model.js';
import { ingestAlert, acceptAlert, listAlertReview, approveAlerts } from '@server/alerts.js';
import { cleanRecurring, runDueRecurring } from '@server/recurring.js';
import { buildDailySummary, reportDay } from '@server/summary.js';
import { listLoans, createLoan, updateLoan, deleteLoan, addPayment, deletePayment, withStatus } from '@server/loans.js';
import { CATEGORIES } from '@server/categorize.js';
import { localNow, isYmd, monthRange } from '@server/time.js';
import { readBackup } from '@server/backup.js';

const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Phnom_Penh';
const store = createStore();
const today = () => localNow(TZ).date;
let ready = null;

export class LocalApiError extends Error { constructor(m, status) { super(m); this.status = status; } }
const notFound = () => { throw new LocalApiError('Not found', 404); };

function start() {
  if (!ready) {
    ready = store.open().then(async () => {
      await runDueRecurring(store.repo, today()); // repeat payments due while the page was closed
      setInterval(() => runDueRecurring(store.repo, today()).catch(() => {}), 60 * 1000);
    });
  }
  return ready;
}
export const onStoreChange = (f) => store.onChange(f);

const routes = [
  ['GET', /^\/meta$/, async () => {
    const [settings, pendingAlerts] = await Promise.all([store.repo.getSettings(), store.repo.countPendingAlerts()]);
    return { today: today(), tz: TZ, settings, pendingAlerts, categories: CATEGORIES, preview: true, storage: store.mode,
      canRestoreBackup: store.canRestoreBackup,
      ingest: { tokenSet: false }, telegram: { botSet: false, chatSet: false, mode: 'off', error: null } };
  }],
  ['GET', /^\/backup$/, () => store.repo.exportBackup()],
  ['POST', /^\/backup\/restore$/, (m, q, body) => store.repo.restoreBackup(readBackup(body))],
  ['GET', /^\/entries$/, async (m, q) => {
    let { from, to, month } = q;
    if (month) { if (!/^\d{4}-\d{2}$/.test(month)) throw new ValidationError('month must be YYYY-MM'); ({ from, to } = monthRange(month)); }
    if ((from && !isYmd(from)) || (to && !isYmd(to))) throw new ValidationError('from/to must be YYYY-MM-DD');
    return store.repo.listEntries({ from, to });
  }],
  ['POST', /^\/entries$/, async (m, q, b) => (await store.repo.createEntry(b || {}, { source: 'manual' })) || notFound()],
  ['GET', /^\/entries\/([\w-]+)$/, async ([, id]) => {
    const entry = await store.repo.getEntry(id) || notFound();
    const alert = entry.source === 'bank' ? await store.repo.alertForEntry(id) : null;
    const repeat = entry.recurringId ? await store.repo.getRecurring(entry.recurringId) : null;
    const loan = await store.repo.loanForEntry(id);
    return { entry, alert: alert && { rawText: alert.rawText, channel: alert.channel, receivedAt: alert.receivedAt }, repeat, loan };
  }],
  ['PUT', /^\/entries\/([\w-]+)$/, async ([, id], q, b) => (await store.repo.updateEntry(id, b || {})) || notFound()],
  ['DELETE', /^\/entries\/([\w-]+)$/, async ([, id]) => ((await store.repo.deleteEntry(id)) ? null : notFound())],

  ['GET', /^\/alerts\/review$/, (m, q) => listAlertReview(store.repo, q.page)],
  ['POST', /^\/alerts\/approve$/, async (m, q, body) => {
    const result = await approveAlerts(store.repo, body);
    if (result.error) throw new LocalApiError(result.error, 409);
    return result;
  }],
  ['GET', /^\/alerts$/, async (m, q) => {
    const alerts = await store.repo.listAlerts({ status: q.status, limit: Math.min(Number(q.limit) || 50, 200) });
    for (const a of alerts) if (a.entryId) a.entry = await store.repo.getEntry(a.entryId);
    return alerts.filter((a) => !a.entryId || a.entry || a.status !== 'logged');
  }],
  ['POST', /^\/alerts$/, async (m, q, b) => {
    if (!b?.text || typeof b.text !== 'string') throw new ValidationError('Paste the alert text');
    const r = await ingestAlert(store.repo, { text: b.text, channel: 'paste', tz: TZ });
    return { status: r.status, entry: r.entry, alert: r.alert, parsed: r.parsed };
  }],
  ['POST', /^\/alerts\/([\w-]+)\/accept$/, async ([, id], q, b) => (await acceptAlert(store.repo, id, b || {})) || notFound()],
  ['POST', /^\/alerts\/([\w-]+)\/dismiss$/, async ([, id]) => (await store.repo.setAlertStatus(id, 'dismissed')) || notFound()],

  ['GET', /^\/recurring$/, async () => store.repo.listRecurring()],
  ['POST', /^\/recurring$/, async (m, q, b) => {
    const r = await store.repo.saveRecurring(cleanRecurring(b || {}, null, today()));
    await runDueRecurring(store.repo, today());
    return store.repo.getRecurring(r.id);
  }],
  ['PUT', /^\/recurring\/([\w-]+)$/, async ([, id], q, b) => {
    const existing = await store.repo.getRecurring(id) || notFound();
    await store.repo.saveRecurring(cleanRecurring(b || {}, existing, today()));
    await runDueRecurring(store.repo, today());
    return store.repo.getRecurring(id);
  }],
  ['DELETE', /^\/recurring\/([\w-]+)$/, async ([, id]) => ((await store.repo.deleteRecurring(id)) ? null : notFound())],

  ['GET', /^\/loans$/, async () => listLoans(store.repo, today())],
  ['POST', /^\/loans$/, async (m, q, b) => createLoan(store.repo, b || {}, today())],
  ['GET', /^\/loans\/([\w-]+)$/, async ([, id]) => withStatus(await store.repo.getLoan(id), today()) || notFound()],
  ['PUT', /^\/loans\/([\w-]+)$/, async ([, id], q, b) => (await updateLoan(store.repo, id, b || {}, today())) || notFound()],
  ['DELETE', /^\/loans\/([\w-]+)$/, async ([, id]) => ((await deleteLoan(store.repo, id)) ? null : notFound())],
  ['POST', /^\/loans\/([\w-]+)\/payments$/, async ([, id], q, b) => (await addPayment(store.repo, id, b || {}, today())) || notFound()],
  ['DELETE', /^\/loans\/([\w-]+)\/payments\/([\w-]+)$/, async ([, id, pid]) => (await deletePayment(store.repo, id, pid, today())) || notFound()],

  ['GET', /^\/settings$/, async () => store.repo.getSettings()],
  ['PUT', /^\/settings$/, async (m, q, b) => { const { lastSummaryDate, ...patch } = b || {}; return store.repo.updateSettings(patch); }],
  ['GET', /^\/summary$/, async (m, q) => {
    const date = isYmd(q.date) ? q.date : reportDay((await store.repo.getSettings()).summaryTime, today());
    return { date, text: await buildDailySummary(store.repo, date, { today: today() }) };
  }],
  ['POST', /^\/summary\/send$/, async () => { throw new LocalApiError('Sending to Telegram needs the real server. This preview shows the message only.', 400); }],
];

export async function localApi(method, fullPath, body) {
  await start();
  const [path, qs = ''] = fullPath.split('?');
  const query = Object.fromEntries(new URLSearchParams(qs));
  for (const [m, re, fn] of routes) {
    const match = m === method && path.match(re);
    if (match) {
      try { return await fn(match, query, body === undefined ? undefined : JSON.parse(JSON.stringify(body))); }
      catch (e) { if (e instanceof ValidationError) throw new LocalApiError(e.message, 400); throw e; }
    }
  }
  throw new LocalApiError('Not found', 404);
}

/** Saves a file through claude.ai's downloads capability; falls back to copying the text. */
export async function saveFile(filename, text) {
  const dl = await window.claude?.use?.('downloads').catch(() => null);
  if (dl) { await dl.save({ filename, data: text }); return 'saved'; }
  await navigator.clipboard.writeText(text);
  return 'copied';
}
