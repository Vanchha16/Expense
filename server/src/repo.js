import crypto from 'node:crypto';
import { isHm } from './time.js';
import { parseKhqr } from './khqr.js';
import { ValidationError, cleanEntry, roundAmount } from './model.js';
import { backupCounts, makeBackup } from './backup.js';
import { sqliteDriver } from './database-driver.js';

export { ValidationError, cleanEntry, roundAmount };

const SETTINGS_DEFAULTS = {
  rate: '0',               // riel per 1 USD; 0 keeps currencies apart
  defaultCur: 'USD',
  autoLogAlerts: '1',      // log parsed alerts straight away (else everything waits for review)
  shortcutEnabled: '1',    // accept notifications posted by the iPhone Shortcut (off: /api/ingest drops them)
  summaryEnabled: '1',
  summaryTime: '00:00',       // 00:00 sends the report for the day that just ended
  lastSummaryDate: '',
  bakongAccts: '{}',      // { USD: {id, acct, name, city}, KHR: {...} } learned from your own bank QR
};

const jsonRow = (rows, key) => {
  try { const v = JSON.parse(rows.find((r) => r.k === key)?.v ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
};

const mapEntry = (r) => r && ({
  id: r.id, date: r.date, time: r.time, type: r.type, amount: Number(r.amount), cur: r.cur, cat: r.cat, note: r.note,
  source: r.source, bank: r.bank, counterparty: r.counterparty, ref: r.ref, recurringId: r.recurring_id,
  createdAt: r.created_at,
});

const mapAlert = (r) => r && ({
  id: r.id, rawText: r.raw_text, channel: r.channel, status: r.status, reasons: r.reasons ? r.reasons.split('\n') : [],
  parsed: typeof r.parsed === 'string' ? JSON.parse(r.parsed) : r.parsed, entryId: r.entry_id, receivedAt: r.received_at,
});

const mapRecurring = (r) => r && ({
  id: r.id, name: r.name, type: r.type, amount: Number(r.amount), cur: r.cur, cat: r.cat, note: r.note, freq: r.freq,
  every: r.every_n, anchorDay: r.anchor_day, startDate: r.start_date, endDate: r.end_date, nextDate: r.next_date,
  active: !!r.active,
});

const mapPayment = (p) => ({ id: p.id, date: p.date, amount: Number(p.amount), note: p.note, entryId: p.entry_id, createdAt: p.created_at });
const mapLoan = (r, pays) => ({
  id: r.id, person: r.person, dir: r.dir, amount: Number(r.amount), cur: r.cur, date: r.date, dueDate: r.due_date, note: r.note,
  entryId: r.entry_id, createdAt: r.created_at, payments: pays.map(mapPayment),
});

const str = (v, max) => String(v ?? '').trim().slice(0, max);

async function insertRows(connection, table, columns, rows) {
  if (!rows.length) return;
  const rowSize = rows[0].length;
  const batchSize = Math.floor(900 / rowSize);
  const row = `(${Array(rowSize).fill('?').join(',')})`;
  for (let start = 0; start < rows.length; start += batchSize) {
    const batch = rows.slice(start, start + batchSize);
    await connection.execute(`INSERT INTO ${table} (${columns}) VALUES ${batch.map(() => row).join(',')}`, batch.flat());
  }
}

export function createRepo(db) {
  return createSqlRepo(sqliteDriver(db), db);
}

export function createSqlRepo(driver, db) {
  const { query: q, execute: run } = driver;

  async function readLoans(connection = driver) {
    const payments = new Map();
    for (const payment of await connection.query('SELECT * FROM loan_payments ORDER BY date, created_at')) {
      if (!payments.has(payment.loan_id)) payments.set(payment.loan_id, []);
      payments.get(payment.loan_id).push(payment);
    }
    return (await connection.query('SELECT * FROM loans ORDER BY date DESC, created_at DESC'))
      .map((row) => mapLoan(row, payments.get(row.id) || []));
  }

  // Menu message ids by chat. The first version kept a single "chatId:messageId" under telegramMenu.
  function telegramMenus(rows, legacy) {
    const menus = {};
    const [oldChat, oldId] = String(legacy || '').split(':');
    if (oldChat && Number(oldId) > 0) menus[oldChat] = Number(oldId);
    for (const r of rows) {
      if (r.k.startsWith('telegramMenu:') && Number(r.v) > 0) menus[r.k.slice('telegramMenu:'.length)] = Number(r.v);
    }
    return menus;
  }

  const readAccts = (raw) => {
    try {
      const o = JSON.parse(raw || '{}'), out = {};
      for (const c of ['USD', 'KHR']) {
        const a = o[c];
        if (a && /^(29|30)\d\d/.test(a.acct) && a.acct.length < 200) out[c] = { id: String(a.id || '').slice(0, 60), acct: a.acct, name: String(a.name || '').slice(0, 25), city: String(a.city || '').slice(0, 15), qr: /^0002\d\d/.test(a.qr) && a.qr.length <= 400 ? a.qr : '', photo: /^[\w-]{10,200}$/.test(a.photo || '') ? a.photo : '' };
      }
      return out;
    } catch { return {}; }
  };

  async function readSettings(connection = driver) {
    const rows = await connection.query('SELECT k, v FROM settings');
    const s = { ...SETTINGS_DEFAULTS, ...Object.fromEntries(rows.map((r) => [r.k, r.v])) };
    return {
      rate: Number(s.rate) > 0 ? Number(s.rate) : 0,
      defaultCur: s.defaultCur === 'KHR' ? 'KHR' : 'USD',
      autoLogAlerts: s.autoLogAlerts === '1',
      shortcutEnabled: s.shortcutEnabled !== '0',
      summaryEnabled: s.summaryEnabled === '1',
      summaryTime: isHm(s.summaryTime) ? s.summaryTime : '00:00',
      lastSummaryDate: s.lastSummaryDate,
      bakongAccts: readAccts(s.bakongAccts),
      telegramChats: jsonRow(rows, 'telegramChats').filter((c) => /^-?\d{1,20}$/.test(String(c))).map(String), // chats added in the app, on top of TELEGRAM_CHAT_ID
      telegramRequests: jsonRow(rows, 'telegramRequests'), // unknown chats that wrote to the bot and wait to be allowed
      telegramMenus: telegramMenus(rows, s.telegramMenu), // { chatId: messageId } of the bot's menu message in each chat
    };
  }

  async function writeSettings(connection, patch) {
    const out = {};
    if (patch.rate !== undefined) {
      const r = Number(String(patch.rate).replace(/[,\s]/g, ''));
      out.rate = Number.isFinite(r) && r > 0 && r < 1e6 ? String(r) : '0';
    }
    if (patch.defaultCur !== undefined) out.defaultCur = patch.defaultCur === 'KHR' ? 'KHR' : 'USD';
    if (patch.autoLogAlerts !== undefined) out.autoLogAlerts = patch.autoLogAlerts ? '1' : '0';
    if (patch.shortcutEnabled !== undefined) out.shortcutEnabled = patch.shortcutEnabled ? '1' : '0';
    if (patch.summaryEnabled !== undefined) out.summaryEnabled = patch.summaryEnabled ? '1' : '0';
    if (patch.summaryTime !== undefined) {
      if (!isHm(patch.summaryTime)) throw new ValidationError('summaryTime must be HH:MM');
      out.summaryTime = patch.summaryTime;
    }
    if (patch.bakongQr !== undefined) {
      let q;
      try { q = parseKhqr(patch.bakongQr); } catch (e) { throw new ValidationError(e.message); }
      const rows = await connection.query('SELECT k, v FROM settings WHERE k = ?', ['bakongAccts']);
      out.bakongAccts = JSON.stringify({ ...readAccts(rows[0]?.v), [q.cur]: { id: q.id, acct: q.acct, name: q.name, city: q.city, qr: q.hasAmount ? '' : q.qr, photo: /^[\w-]{10,200}$/.test(patch.bakongPhoto || '') ? patch.bakongPhoto : '' } });
    }
    if (patch.telegramChats !== undefined) {
      const ids = [...new Set((Array.isArray(patch.telegramChats) ? patch.telegramChats : []).map((c) => String(c).trim()))];
      if (ids.some((c) => !/^-?\d{1,20}$/.test(c))) throw new ValidationError('A Telegram chat id is a number, like 123456789');
      if (ids.length > 10) throw new ValidationError('At most 10 extra Telegram chats');
      out.telegramChats = JSON.stringify(ids);
      const waiting = jsonRow(await connection.query('SELECT k, v FROM settings WHERE k = ?', ['telegramRequests']), 'telegramRequests');
      out.telegramRequests = JSON.stringify(waiting.filter((r) => !ids.includes(String(r.id))));
    }
    if (patch.clearTelegramRequests) out.telegramRequests = '[]';
    if (patch.lastSummaryDate !== undefined) out.lastSummaryDate = String(patch.lastSummaryDate);
    // One row per chat, so two chats saving their menus at the same moment never overwrite each other.
    for (const [chat, id] of Object.entries(patch.telegramMenus || {})) {
      if (/^-?\d{1,20}$/.test(chat) && Number.isInteger(Number(id)) && Number(id) > 0) out[`telegramMenu:${chat}`] = String(id);
    }
    for (const [k, v] of Object.entries(out)) {
      await connection.execute('INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', [k, v]);
    }
  }

  return {
    db,

    /* ---------- backup ---------- */
    async exportBackup() {
      return driver.transaction('read', async (connection) => makeBackup({
        entries: (await connection.query('SELECT * FROM entries ORDER BY date, created_at, id'))
          .map((row) => ({ ...mapEntry(row), dedupeKey: row.dedupe_key, updatedAt: row.updated_at })),
        alerts: (await connection.query('SELECT * FROM alerts ORDER BY received_at, id'))
          .map((row) => ({ ...mapAlert(row), dedupeKey: row.dedupe_key })),
        recurring: (await connection.query('SELECT * FROM recurring ORDER BY id')).map(mapRecurring),
        loans: await readLoans(connection),
        settings: await readSettings(connection),
      }));
    },
    async restoreBackup(data) {
      return driver.transaction('restore', async (connection) => {
        const { entries, alerts, recurring, loans, settings } = data;
        const { execute } = connection;
        await execute('DELETE FROM loans');
        await execute('DELETE FROM alerts');
        await execute('DELETE FROM entries');
        await execute('DELETE FROM recurring');
        await insertRows(connection, 'entries',
          'id, date, time, type, amount, cur, cat, note, source, bank, counterparty, ref, recurring_id, dedupe_key, created_at, updated_at',
          entries.map((e) => [e.id, e.date, e.time, e.type, e.amount, e.cur, e.cat, e.note, e.source, e.bank, e.counterparty,
            e.ref, e.recurringId, e.dedupeKey, e.createdAt, e.updatedAt]));
        await insertRows(connection, 'alerts',
          'id, raw_text, channel, status, reasons, parsed, entry_id, dedupe_key, received_at',
          alerts.map((a) => [a.id, a.rawText, a.channel, a.status, a.reasons.join('\n'), a.parsed && JSON.stringify(a.parsed),
            a.entryId, a.dedupeKey, a.receivedAt]));
        await insertRows(connection, 'recurring',
          'id, name, type, amount, cur, cat, note, freq, every_n, anchor_day, start_date, end_date, next_date, active',
          recurring.map((r) => [r.id, r.name, r.type, r.amount, r.cur, r.cat, r.note, r.freq, r.every, r.anchorDay,
            r.startDate, r.endDate, r.nextDate, r.active]));
        await insertRows(connection, 'loans', 'id, person, dir, amount, cur, date, due_date, note, entry_id, created_at',
          loans.map((l) => [l.id, l.person, l.dir, l.amount, l.cur, l.date, l.dueDate, l.note, l.entryId, l.createdAt]));
        await insertRows(connection, 'loan_payments', 'id, loan_id, date, amount, note, entry_id, created_at',
          loans.flatMap((l) => l.payments.map((p) => [p.id, l.id, p.date, p.amount, p.note, p.entryId, p.createdAt])));
        await writeSettings(connection, settings);
        return backupCounts(data);
      });
    },

    /* ---------- entries ---------- */
    async listEntries({ from, to } = {}) {
      const where = [], params = [];
      if (from) { where.push('date >= ?'); params.push(from); }
      if (to) { where.push('date <= ?'); params.push(to); }
      const rows = await q(`SELECT * FROM entries ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY date DESC, COALESCE(time,'99:99') DESC, created_at DESC`, params);
      return rows.map(mapEntry);
    },
    async getEntry(id) {
      return mapEntry((await q('SELECT * FROM entries WHERE id = ?', [id]))[0]);
    },
    // Returns the new entry, or null when an entry with the same dedupe key already exists.
    async createEntry(input, meta = {}) {
      const e = cleanEntry(input);
      const amount = roundAmount(e.amount, e.cur);
      if (amount <= 0) return null;
      const id = input.id && /^[0-9a-f-]{36}$/i.test(input.id) ? input.id : crypto.randomUUID();
      const changed = await run(`INSERT INTO entries
        (id, date, time, type, amount, cur, cat, note, source, bank, counterparty, ref, recurring_id, dedupe_key)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`,
      [id, e.date, e.time ?? null, e.type, amount, e.cur, e.cat, e.note, meta.source || 'manual',
        meta.bank ?? null, meta.counterparty ? str(meta.counterparty, 80) : null, meta.ref ? str(meta.ref, 60) : null,
        meta.recurringId ?? null, meta.dedupeKey ?? null]);
      if (changed === 0) return null;
      return this.getEntry(id);
    },
    // What the bot last asked the user to type in a chat (a loan name or amount); forgotten after 15 minutes.
    async setTelegramAsk(chatId, ask) {
      const k = `telegramAsk:${chatId}`;
      if (!ask) return void (await run('DELETE FROM settings WHERE k = ?', [k]));
      await run('INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', [k, JSON.stringify({ ...ask, at: Date.now() })]);
    },
    async getTelegramAsk(chatId) {
      const r = (await q('SELECT v FROM settings WHERE k = ?', [`telegramAsk:${chatId}`]))[0];
      try {
        const ask = r && JSON.parse(r.v);
        return ask && Date.now() - ask.at < 15 * 60 * 1000 ? ask : null;
      } catch { return null; }
    },
    // Flood protection. Every message the bot sends takes a slot: at most `max` per chat in a rolling `perMs`.
    async takeTelegramSendSlot(chatId, { max, perMs }) {
      const k = `telegramRate:${chatId}`;
      const r = (await q('SELECT v FROM settings WHERE k = ?', [k]))[0];
      let w = null;
      try { w = r && JSON.parse(r.v); } catch { /* start a new window */ }
      const now = Date.now();
      if (!w || now - w.start >= perMs) w = { start: now, count: 0 };
      if (w.count >= max) return false;
      w.count += 1;
      await run('INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', [k, JSON.stringify(w)]);
      return true;
    },
    // When Telegram says "slow down" (429), nothing is sent until the time it names has passed.
    // Newest notification time and count per bank, from alerts that arrived by phone notification or SMS.
    async bankActivity() {
      const rows = await q(`SELECT parsed, received_at FROM alerts WHERE channel = 'sms' AND status IN ('logged', 'pending') ORDER BY received_at DESC LIMIT 400`);
      const out = {};
      for (const r of rows) {
        let bank = null;
        try { bank = (typeof r.parsed === 'string' ? JSON.parse(r.parsed) : r.parsed)?.bank; } catch { /* skip */ }
        if (!bank) continue;
        const o = out[bank] ||= { bank, last: r.received_at, count: 0 };
        o.count++;
      }
      return Object.values(out);
    },
    // Remembers a chat that is not allowed yet, so the owner can allow it from Settings (newest five, no repeats).
    async noteTelegramRequest({ id, name }) {
      const rows = await q('SELECT k, v FROM settings WHERE k = ?', ['telegramRequests']);
      const waiting = jsonRow(rows, 'telegramRequests');
      if (waiting.some((r) => String(r.id) === String(id))) return;
      const next = [{ id: String(id), name: String(name || '').slice(0, 40), at: Date.now() }, ...waiting].slice(0, 5);
      await run('INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', ['telegramRequests', JSON.stringify(next)]);
    },
    async getNote(key) {
      return (await q('SELECT v FROM settings WHERE k = ?', [key]))[0]?.v ?? null;
    },
    async setNote(key, value) {
      await run('INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', [key, String(value)]);
    },
    async getTelegramBlock() {
      const r = (await q('SELECT v FROM settings WHERE k = ?', ['telegramBlockedUntil']))[0];
      return Number(r?.v) || 0;
    },
    async setTelegramBlock(until) {
      await run('INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', ['telegramBlockedUntil', String(Math.round(until))]);
    },
    // True the first time a Telegram message is seen, so a retried delivery never repeats its action.
    async claimTelegramMessage(messageKey) {
      return (await run('INSERT INTO telegram_quick_adds (message_key) VALUES (?) ON CONFLICT DO NOTHING', [messageKey])) > 0;
    },
    async createTelegramQuickAdd(input, messageKey) {
      return driver.transaction('write', async (connection) => {
        // Keep the marker independent of the payment so a retry after Undo cannot recreate it.
        const accepted = await connection.execute('INSERT INTO telegram_quick_adds (message_key) VALUES (?) ON CONFLICT DO NOTHING', [messageKey]);
        if (!accepted) return { duplicate: true, entry: null };
        const store = createSqlRepo(connection);
        const entry = await store.createEntry(input, { dedupeKey: messageKey });
        // A restored payment can already have this key even if its message marker is missing.
        return { entry, duplicate: !entry && await store.entryExistsWithKey(messageKey) };
      });
    },
    async updateEntry(id, input) {
      const old = await this.getEntry(id);
      if (!old) return null;
      const e = { ...old, ...cleanEntry(input, { partial: true }) };
      await run('UPDATE entries SET date=?, time=?, type=?, amount=?, cur=?, cat=?, note=?, updated_at=? WHERE id=?',
        [e.date, e.time, e.type, roundAmount(e.amount, e.cur), e.cur, e.cat, e.note, new Date().toISOString(), id]);
      return this.getEntry(id);
    },
    async deleteEntry(id) {
      return (await run('DELETE FROM entries WHERE id = ?', [id])) > 0;
    },
    // "Loan" and "Own transfer" are set by matching one payment, so they say nothing about the payee's next one.
    async lastCategoryFor(counterparty, type) {
      const r = await q(`SELECT cat FROM entries WHERE counterparty = ? AND type = ? AND cat NOT IN ('Loan', 'Own transfer') ORDER BY updated_at DESC, created_at DESC LIMIT 1`, [counterparty, type]);
      return r[0]?.cat || null;
    },
    async entryExistsWithKey(key) {
      return (await q('SELECT 1 FROM entries WHERE dedupe_key = ? LIMIT 1', [key])).length > 0;
    },

    /* ---------- bank alerts ---------- */
    withAlertWrite(action) {
      return driver.transaction('write', (connection) => action(createSqlRepo(connection)));
    },
    async queueWingStatement(transactions) {
      return driver.transaction('write', async (connection) => {
        const unique = [...new Map(transactions.map((row) => [row.dedupeKey, row])).values()];
        const queued = { in: 0, out: 0 };
        for (let offset = 0; offset < unique.length; offset += 400) {
          const batch = unique.slice(offset, offset + 400);
          const keys = batch.map(({ dedupeKey }) => dedupeKey);
          const parameters = keys.map(() => '?').join(',');
          const seen = await connection.query(`SELECT dedupe_key FROM entries WHERE dedupe_key IN (${parameters})
            UNION SELECT dedupe_key FROM alerts WHERE dedupe_key IN (${parameters})`, [...keys, ...keys]);
          const existing = new Set(seen.map(({ dedupe_key }) => dedupe_key));
          const newTransactions = batch.filter(({ dedupeKey }) => !existing.has(dedupeKey));
          const rows = newTransactions
            .map(({ type, cents, cur, date, time, note, dedupeKey }) => {
              const amount = cents / 100;
              const parsed = { bank: 'Wing', type, amount, cur, date, time, cat: 'Other', counterparty: note, dedupeKey };
              const rawText = `Wing statement · ${date} ${time} · ${type === 'in' ? 'Money in' : 'Money out'} · ${amount} ${cur}\n${note}`;
              const reason = 'Review this statement transaction before logging it.';
              return [crypto.randomUUID(), rawText, 'telegram', 'pending', reason, JSON.stringify(parsed), dedupeKey];
            });
          await insertRows(connection, 'alerts', 'id, raw_text, channel, status, reasons, parsed, dedupe_key', rows);
          for (const { type } of newTransactions) queued[type]++;
        }
        return queued;
      });
    },
    async createAlert({ rawText, channel, status, reasons = [], parsed = null, entryId = null, dedupeKey = null }) {
      const id = crypto.randomUUID();
      await run('INSERT INTO alerts (id, raw_text, channel, status, reasons, parsed, entry_id, dedupe_key) VALUES (?,?,?,?,?,?,?,?)',
        [id, String(rawText).slice(0, 4000), channel, status, reasons.join('\n').slice(0, 400), parsed ? JSON.stringify(parsed) : null, entryId, dedupeKey]);
      return this.getAlert(id);
    },
    async getAlert(id) {
      return mapAlert((await q('SELECT * FROM alerts WHERE id = ?', [id]))[0]);
    },
    async listAlerts({ status, bank, limit = 50 } = {}) {
      const where = [], params = [];
      if (status) { where.push('status = ?'); params.push(status); }
      if (bank) {
        where.push('entry_id IN (SELECT id FROM entries WHERE LOWER(TRIM(bank)) IN (?, ?))');
        params.push(bank, `${bank} bank`);
      }
      const rows = await q(`SELECT * FROM alerts ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY received_at DESC, id DESC LIMIT ?`, [...params, limit]);
      return rows.map(mapAlert);
    },
    async pendingAlertWithKey(key) {
      return (await q(`SELECT 1 FROM alerts WHERE dedupe_key = ? AND status = 'pending' LIMIT 1`, [key])).length > 0;
    },
    async alertExistsWithKey(key) {
      return (await q('SELECT 1 FROM alerts WHERE dedupe_key = ? LIMIT 1', [key])).length > 0;
    },
    async hasImportedAlert(key, rawText) {
      const matches = await q(`SELECT 1 FROM alerts WHERE dedupe_key = ? AND raw_text = ?
        AND (status = 'pending' OR (status = 'logged' AND entry_id IN (SELECT id FROM entries))) LIMIT 1`,
      [key, rawText.slice(0, 4000)]);
      return matches.length > 0;
    },
    async setAlertStatus(id, status, entryId = null) {
      await run('UPDATE alerts SET status = ?, entry_id = COALESCE(?, entry_id) WHERE id = ?', [status, entryId, id]);
      return this.getAlert(id);
    },
    async alertForEntry(entryId) {
      return mapAlert((await q('SELECT * FROM alerts WHERE entry_id = ? ORDER BY received_at DESC LIMIT 1', [entryId]))[0]);
    },
    async countPendingAlerts() {
      return Number((await q(`SELECT COUNT(*) AS n FROM alerts WHERE status = 'pending'`))[0].n);
    },

    /* ---------- repeat payments ---------- */
    async listRecurring() {
      return (await q('SELECT * FROM recurring ORDER BY active DESC, next_date IS NULL, next_date, name')).map(mapRecurring);
    },
    async getRecurring(id) {
      return mapRecurring((await q('SELECT * FROM recurring WHERE id = ?', [id]))[0]);
    },
    async saveRecurring(r) {
      await run(`INSERT INTO recurring (id, name, type, amount, cur, cat, note, freq, every_n, anchor_day, start_date, end_date, next_date, active)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name, type=excluded.type, amount=excluded.amount, cur=excluded.cur, cat=excluded.cat,
          note=excluded.note, freq=excluded.freq, every_n=excluded.every_n, anchor_day=excluded.anchor_day, start_date=excluded.start_date,
          end_date=excluded.end_date, next_date=excluded.next_date, active=excluded.active`,
      [r.id, r.name, r.type, roundAmount(r.amount, r.cur), r.cur, r.cat, r.note, r.freq, r.every, r.anchorDay, r.startDate,
        r.endDate || null, r.nextDate || null, r.active ? 1 : 0]);
      return this.getRecurring(r.id);
    },
    async setRecurringNext(id, nextDate) {
      await run('UPDATE recurring SET next_date = ? WHERE id = ?', [nextDate, id]);
    },
    async deleteRecurring(id) {
      return (await run('DELETE FROM recurring WHERE id = ?', [id])) > 0;
    },

    /* ---------- loans ---------- */
    async listLoans() { return readLoans(); },
    async getLoan(id) {
      const r = (await q('SELECT * FROM loans WHERE id = ?', [id]))[0];
      return r ? mapLoan(r, await q('SELECT * FROM loan_payments WHERE loan_id = ? ORDER BY date, created_at', [id])) : null;
    },
    async insertLoan(l) {
      await run('INSERT INTO loans (id, person, dir, amount, cur, date, due_date, note, entry_id) VALUES (?,?,?,?,?,?,?,?,?)',
        [l.id, l.person, l.dir, l.amount, l.cur, l.date, l.dueDate, l.note, l.entryId]);
    },
    async updateLoan(id, l) {
      await run('UPDATE loans SET person=?, dir=?, amount=?, cur=?, date=?, due_date=?, note=? WHERE id=?',
        [l.person, l.dir, l.amount, l.cur, l.date, l.dueDate, l.note, id]);
    },
    async deleteLoan(id) {
      await run('DELETE FROM loan_payments WHERE loan_id = ?', [id]);
      return (await run('DELETE FROM loans WHERE id = ?', [id])) > 0;
    },
    async insertLoanPayment(loanId, p) {
      await run('INSERT INTO loan_payments (id, loan_id, date, amount, note, entry_id) VALUES (?,?,?,?,?,?)', [p.id, loanId, p.date, p.amount, p.note, p.entryId]);
    },
    async deleteLoanPayment(loanId, id) {
      return (await run('DELETE FROM loan_payments WHERE id = ? AND loan_id = ?', [id, loanId])) > 0;
    },
    // Moves a loan's or payback's link from one money entry to another (a hand-logged copy to the bank's own).
    async relinkLoanEntry(fromId, toId) {
      await run('UPDATE loans SET entry_id = ? WHERE entry_id = ?', [toId, fromId]);
      await run('UPDATE loan_payments SET entry_id = ? WHERE entry_id = ?', [toId, fromId]);
    },
    // The loan a money in/out entry belongs to, if it was logged by one.
    async loanForEntry(entryId) {
      const r = (await q(`SELECT l.id, l.person, l.dir FROM loans l WHERE l.entry_id = ?
        UNION SELECT l.id, l.person, l.dir FROM loan_payments p JOIN loans l ON l.id = p.loan_id WHERE p.entry_id = ? LIMIT 1`, [entryId, entryId]))[0];
      return r ? { id: r.id, person: r.person, dir: r.dir } : null;
    },

    /* ---------- settings ---------- */
    async getSettings() { return readSettings(); },
    async updateSettings(patch) {
      return driver.transaction('write', async (connection) => {
        await writeSettings(connection, patch);
        return readSettings(connection);
      });
    },
  };
}
