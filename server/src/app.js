import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { ValidationError } from './repo.js';
import { ingestAlert, isNoiseNotification, acceptAlert, listAlertReview, approveAlerts, listAlertsWithEntries, sourceBankForIngest, notificationDateForIngest } from './alerts.js';
import { cleanRecurring, runDueRecurring } from './recurring.js';
import { buildDailySummary, reportDay } from './summary.js';
import { listLoans, createLoan, updateLoan, deleteLoan, addPayment, deletePayment, withStatus } from './loans.js';
import { CATEGORIES } from './categorize.js';
import { localNow, isYmd, monthRange } from './time.js';
import { BACKUP_LIMIT, readBackup } from './backup.js';
import { replyFor, replyExtra } from './telegram.js';

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
export const sameSecret = (a, b) => !!a && !!b && crypto.timingSafeEqual(sha(a), sha(b));

export function createApp({
  repo, config, scheduler = null, webDist = null,
  bot = /** @type {import('./telegram.js').TelegramBot | null} */ (null),
  waitUntil = /** @type {((task: Promise<unknown>) => void) | null} */ (null),
}) {
  const app = express();
  app.disable('x-powered-by');
  // A payment on a loan (bank alert, Telegram or the app) takes down the payback QR the bot showed for it.
  if (bot?.enabled) repo.onLoanPaid = (loanId) => bot.clearPaybackQr(loanId);
  app.use((req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' });
    if (config.corsOrigin) {
      res.set({ 'Access-Control-Allow-Origin': config.corsOrigin, 'Access-Control-Allow-Headers': 'authorization, content-type, x-ingest-token', 'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE' });
      if (req.method === 'OPTIONS') return res.sendStatus(204);
    }
    next();
  });

  const bearer = (req) => (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const requireApp = (req, res, next) => {
    if (!config.appToken || sameSecret(bearer(req), config.appToken)) return next();
    res.status(401).json({ error: 'Wrong or missing access code' });
  };
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  const today = () => localNow(config.tz).date;

  // Accept larger JSON only for authenticated restores.
  app.post('/api/backup/restore', requireApp, express.json({ limit: BACKUP_LIMIT }), wrap(async (req, res) => {
    const restored = await repo.restoreBackup(readBackup(req.body));
    res.set('Cache-Control', 'no-store').json(restored);
  }));
  app.use(express.json({ limit: '100kb' }));

  app.get('/api/health', (req, res) => res.json({ ok: true }));
  app.get('/api/auth/config', (req, res) => res.set('Cache-Control', 'no-store').json({ mode: 'code' }));

  /* ---------- SMS forwarders / shortcuts: POST an alert in ---------- */
  app.post('/api/ingest', express.text({ type: 'text/*', limit: '20kb' }), wrap(async (req, res) => {
    const token = req.get('x-ingest-token') || req.query.token || bearer(req);
    const allowed = (config.ingestToken && sameSecret(token, config.ingestToken)) || (config.appToken && sameSecret(token, config.appToken)) || !config.appToken;
    if (!allowed) return res.status(401).json({ error: 'Wrong or missing ingest token' });
    // Accept the common shapes SMS-forwarder apps send: {text}, {message}, {body}, {msg} or a raw text body.
    const b = req.body || {};
    const text = typeof b === 'string' ? b : b.text || b.message || b.body || b.msg || b.content;
    if (!text || typeof text !== 'string') return res.status(400).json({ error: 'Send the alert as JSON {"text": "..."}' });
    const channel = b.channel === 'paste' ? 'paste' : 'sms';
    // The owner can switch the iPhone Shortcut off in Settings; its notifications are then dropped before anything is saved.
    if (channel === 'sms' && !(await repo.getSettings()).shortcutEnabled) return res.status(200).json({ status: 'off' });
    const sourceBank = sourceBankForIngest(b.bank, text);
    const notificationAt = notificationDateForIngest(b.notificationAt);
    // Phone notifications with no amount and no reference (offers, security notices) are dropped quietly.
    if (channel === 'sms' && isNoiseNotification(text, { tz: config.tz, sourceBank })) return res.status(200).json({ status: 'ignored' });
    const r = await ingestAlert(repo, { text, channel, tz: config.tz, sourceBank, notificationAt });
    // Payments that arrive on their own (SMS forwarder) are not seen by anyone, so tell the owner on Telegram.
    // Duplicates stay quiet. A failed message never fails the ingest.
    if (channel === 'sms' && bot?.connected && (r.status === 'logged' || r.status === 'pending')) {
      const notice = bot.send(replyFor(r), undefined, replyExtra(r)).catch((e) => console.error('Telegram notice failed:', e.message));
      if (waitUntil) waitUntil(notice); else await notice;
    }
    res.status(r.status === 'logged' ? 201 : 200).json({ status: r.status, entry: r.entry, alert: r.alert });
  }));

  /* ---------- Telegram webhook (when TELEGRAM_MODE=webhook) ---------- */
  app.post('/telegram/webhook', (req, res) => {
    if (!bot || config.telegram.mode !== 'webhook' || !sameSecret(req.get('x-telegram-bot-api-secret-token'), config.telegram.webhookSecret)) {
      return res.sendStatus(404);
    }
    const update = bot.claimUpdate(req.body).then((fresh) => fresh && bot.handleUpdate(req.body)).catch((e) => console.error('Telegram update failed:', e.message));
    if (waitUntil) waitUntil(update);
    res.sendStatus(200);
  });

  const api = express.Router();
  api.use(requireApp);

  api.get('/backup', wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store').json(await repo.exportBackup());
  }));

  api.get('/meta', wrap(async (req, res) => {
    const [settings, pendingAlerts] = await Promise.all([repo.getSettings(), repo.countPendingAlerts()]);
    res.json({
      today: today(), tz: config.tz, settings, pendingAlerts, categories: CATEGORIES,
      ingest: { tokenSet: !!config.ingestToken },
      telegram: {
        botSet: !!bot?.enabled, chatSet: !!bot?.connected, serverChats: bot?.baseChatIds?.length ?? 0, mode: config.telegram.mode,
        error: bot?.lastError || scheduler?.state.lastSummaryError || null,
      },
    });
  }));

  /* ---------- entries ---------- */
  api.get('/entries', wrap(async (req, res) => {
    let { from, to, month } = req.query;
    if (month) {
      if (!/^\d{4}-\d{2}$/.test(month)) throw new ValidationError('month must be YYYY-MM');
      ({ from, to } = monthRange(month));
    }
    if ((from && !isYmd(from)) || (to && !isYmd(to))) throw new ValidationError('from/to must be YYYY-MM-DD');
    res.json(await repo.listEntries({ from, to }));
  }));
  api.post('/entries', wrap(async (req, res) => {
    const e = await repo.createEntry(req.body || {}, { source: 'manual' });
    if (!e) return res.status(409).json({ error: 'That entry already exists' });
    res.status(201).json(e);
  }));
  // Everything known about one entry: the alert it came from, or the repeat payment that added it.
  api.get('/entries/:id', wrap(async (req, res) => {
    const entry = await repo.getEntry(req.params.id);
    if (!entry) return res.status(404).json({ error: 'Not found' });
    const [alert, repeat, loan] = await Promise.all([
      entry.source === 'bank' ? repo.alertForEntry(entry.id) : null,
      entry.recurringId ? repo.getRecurring(entry.recurringId) : null,
      repo.loanForEntry(entry.id),
    ]);
    res.json({ entry, alert: alert && { rawText: alert.rawText, channel: alert.channel, receivedAt: alert.receivedAt }, repeat, loan });
  }));
  api.put('/entries/:id', wrap(async (req, res) => {
    const e = await repo.updateEntry(req.params.id, req.body || {});
    e ? res.json(e) : res.status(404).json({ error: 'Not found' });
  }));
  api.delete('/entries/:id', wrap(async (req, res) => {
    (await repo.deleteEntry(req.params.id)) ? res.sendStatus(204) : res.status(404).json({ error: 'Not found' });
  }));

  /* ---------- bank alerts ---------- */
  api.get('/alerts/review', wrap(async (req, res) => res.json(await listAlertReview(repo, req.query.page, req.query.bank))));
  api.post('/alerts/approve', wrap(async (req, res) => {
    const result = await approveAlerts(repo, req.body);
    res.status(result.error ? 409 : 200).json(result);
  }));
  api.get('/alerts', wrap(async (req, res) => res.json(await listAlertsWithEntries(repo, req.query))));
  api.post('/alerts', wrap(async (req, res) => {
    const text = req.body?.text;
    if (!text || typeof text !== 'string') throw new ValidationError('Paste the alert text');
    const r = await ingestAlert(repo, { text, channel: 'paste', tz: config.tz });
    res.json({ status: r.status, entry: r.entry, alert: r.alert, parsed: r.parsed });
  }));
  api.post('/alerts/:id/accept', wrap(async (req, res) => {
    const r = await acceptAlert(repo, req.params.id, req.body || {});
    if (!r) return res.status(404).json({ error: 'Not found' });
    res.json(r);
  }));
  api.post('/alerts/:id/dismiss', wrap(async (req, res) => {
    const a = await repo.getAlert(req.params.id);
    if (!a) return res.status(404).json({ error: 'Not found' });
    res.json(await repo.setAlertStatus(a.id, 'dismissed'));
  }));

  /* ---------- repeat payments ---------- */
  api.get('/recurring', wrap(async (req, res) => res.json(await repo.listRecurring())));
  api.post('/recurring', wrap(async (req, res) => {
    const r = await repo.saveRecurring(cleanRecurring(req.body || {}, null, today()));
    await runDueRecurring(repo, today()); // a payment due today is added right away
    res.status(201).json(await repo.getRecurring(r.id));
  }));
  api.put('/recurring/:id', wrap(async (req, res) => {
    const existing = await repo.getRecurring(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Not found' });
    await repo.saveRecurring(cleanRecurring(req.body || {}, existing, today()));
    await runDueRecurring(repo, today());
    res.json(await repo.getRecurring(existing.id));
  }));
  api.delete('/recurring/:id', wrap(async (req, res) => {
    (await repo.deleteRecurring(req.params.id)) ? res.sendStatus(204) : res.status(404).json({ error: 'Not found' });
  }));

  /* ---------- loans ---------- */
  const found = (res, v) => (v ? res.json(v) : res.status(404).json({ error: 'Not found' }));
  api.get('/loans', wrap(async (req, res) => res.json(await listLoans(repo, today()))));
  api.post('/loans', wrap(async (req, res) => res.status(201).json(await createLoan(repo, req.body || {}, today()))));
  api.get('/loans/:id', wrap(async (req, res) => found(res, withStatus(await repo.getLoan(req.params.id), today()))));
  api.put('/loans/:id', wrap(async (req, res) => found(res, await updateLoan(repo, req.params.id, req.body || {}, today()))));
  api.delete('/loans/:id', wrap(async (req, res) => {
    (await deleteLoan(repo, req.params.id)) ? res.sendStatus(204) : res.status(404).json({ error: 'Not found' });
  }));
  api.post('/loans/:id/payments', wrap(async (req, res) => found(res, await addPayment(repo, req.params.id, req.body || {}, today()))));
  api.delete('/loans/:id/payments/:pid', wrap(async (req, res) => found(res, await deletePayment(repo, req.params.id, req.params.pid, today()))));

  /* ---------- settings & daily summary ---------- */
  api.get('/settings', wrap(async (req, res) => res.json(await repo.getSettings())));
  api.put('/settings', wrap(async (req, res) => {
    const { lastSummaryDate, telegramMenus, telegramRequests, ...patch } = req.body || {}; // bot bookkeeping is not editable from the app
    res.json(await repo.updateSettings(patch));
  }));
  api.get('/summary', wrap(async (req, res) => {
    const date = isYmd(req.query.date) ? req.query.date : reportDay((await repo.getSettings()).summaryTime, today());
    res.json({ date, text: await buildDailySummary(repo, date, { today: today() }) });
  }));
  api.post('/summary/send', wrap(async (req, res) => {
    if (!bot?.connected) return res.status(400).json({ error: 'Telegram is not set up yet. Add TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID on the server.' });
    const text = await buildDailySummary(repo, reportDay((await repo.getSettings()).summaryTime, today()), { today: today() });
    await bot.send(text);
    res.json({ sent: true, text });
  }));

  app.use('/api', api);

  /* ---------- the built web app ---------- */
  if (webDist && fs.existsSync(path.join(webDist, 'index.html'))) {
    app.use(express.static(webDist, { index: false, maxAge: '1h' }));
    app.get(/^\/(?!api\/|telegram\/).*/, (req, res) => res.sendFile(path.join(webDist, 'index.html')));
  }

  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    if (err instanceof ValidationError) return res.status(400).json({ error: err.message });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'The JSON file is too large' });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong on the server' });
  });

  return app;
}
