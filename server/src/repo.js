import crypto from 'node:crypto';
import { isHm } from './time.js';
import { ValidationError, cleanEntry, roundAmount } from './model.js';
import { backupCounts, makeBackup } from './backup.js';

export { ValidationError, cleanEntry, roundAmount };

const SETTINGS_DEFAULTS = {
  rate: '0',               // riel per 1 USD; 0 keeps currencies apart
  defaultCur: 'USD',
  autoLogAlerts: '1',      // log parsed alerts straight away (else everything waits for review)
  summaryEnabled: '1',
  summaryTime: '00:00',       // 00:00 sends the report for the day that just ended
  lastSummaryDate: '',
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

// node:sqlite does not accept undefined or booleans as parameters.
const bind = (params = []) => params.map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));
const str = (v, max) => String(v ?? '').trim().slice(0, max);
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

export function createRepo(db) {
  const cache = new Map();
  const stmt = (sql) => { let s = cache.get(sql); if (!s) { s = db.prepare(sql); cache.set(sql, s); } return s; };
  const q = (sql, params) => stmt(sql).all(...bind(params));          // rows
  const run = (sql, params) => stmt(sql).run(...bind(params)).changes; // number of changed rows

  function transaction(begin, action) {
    db.exec(begin);
    try {
      const result = action();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function readLoans() {
    const payments = new Map();
    for (const payment of q('SELECT * FROM loan_payments ORDER BY date, created_at')) {
      if (!payments.has(payment.loan_id)) payments.set(payment.loan_id, []);
      payments.get(payment.loan_id).push(payment);
    }
    return q('SELECT * FROM loans ORDER BY date DESC, created_at DESC')
      .map((row) => mapLoan(row, payments.get(row.id) || []));
  }

  function readSettings() {
    const rows = q('SELECT k, v FROM settings');
    const s = { ...SETTINGS_DEFAULTS, ...Object.fromEntries(rows.map((r) => [r.k, r.v])) };
    return {
      rate: Number(s.rate) > 0 ? Number(s.rate) : 0,
      defaultCur: s.defaultCur === 'KHR' ? 'KHR' : 'USD',
      autoLogAlerts: s.autoLogAlerts === '1',
      summaryEnabled: s.summaryEnabled === '1',
      summaryTime: isHm(s.summaryTime) ? s.summaryTime : '00:00',
      lastSummaryDate: s.lastSummaryDate,
    };
  }

  function writeSettings(patch) {
    const out = {};
    if (patch.rate !== undefined) {
      const r = Number(String(patch.rate).replace(/[,\s]/g, ''));
      out.rate = Number.isFinite(r) && r > 0 && r < 1e6 ? String(r) : '0';
    }
    if (patch.defaultCur !== undefined) out.defaultCur = patch.defaultCur === 'KHR' ? 'KHR' : 'USD';
    if (patch.autoLogAlerts !== undefined) out.autoLogAlerts = patch.autoLogAlerts ? '1' : '0';
    if (patch.summaryEnabled !== undefined) out.summaryEnabled = patch.summaryEnabled ? '1' : '0';
    if (patch.summaryTime !== undefined) {
      if (!isHm(patch.summaryTime)) throw new ValidationError('summaryTime must be HH:MM');
      out.summaryTime = patch.summaryTime;
    }
    if (patch.lastSummaryDate !== undefined) out.lastSummaryDate = String(patch.lastSummaryDate);
    for (const [k, v] of Object.entries(out)) {
      run('INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', [k, v]);
    }
  }

  return {
    db,

    /* ---------- backup ---------- */
    async exportBackup() {
      return transaction('BEGIN', () => makeBackup({
        entries: q('SELECT * FROM entries ORDER BY date, created_at, id')
          .map((row) => ({ ...mapEntry(row), dedupeKey: row.dedupe_key, updatedAt: row.updated_at })),
        alerts: q('SELECT * FROM alerts ORDER BY received_at, id')
          .map((row) => ({ ...mapAlert(row), dedupeKey: row.dedupe_key })),
        recurring: q('SELECT * FROM recurring ORDER BY id').map(mapRecurring),
        loans: readLoans(),
        settings: readSettings(),
      }));
    },
    async restoreBackup(data) {
      return transaction('BEGIN IMMEDIATE', () => {
        const { entries, alerts, recurring, loans, settings } = data;
        db.exec('DELETE FROM loans; DELETE FROM alerts; DELETE FROM entries; DELETE FROM recurring;');
        for (const e of entries) {
          run(`INSERT INTO entries (id, date, time, type, amount, cur, cat, note, source, bank,
            counterparty, ref, recurring_id, dedupe_key, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [e.id, e.date, e.time, e.type, e.amount, e.cur, e.cat, e.note, e.source, e.bank, e.counterparty,
            e.ref, e.recurringId, e.dedupeKey, e.createdAt, e.updatedAt]);
        }
        for (const a of alerts) {
          run(`INSERT INTO alerts (id, raw_text, channel, status, reasons, parsed, entry_id, dedupe_key, received_at)
            VALUES (?,?,?,?,?,?,?,?,?)`,
          [a.id, a.rawText, a.channel, a.status, a.reasons.join('\n'), a.parsed && JSON.stringify(a.parsed), a.entryId, a.dedupeKey, a.receivedAt]);
        }
        for (const r of recurring) {
          run(`INSERT INTO recurring (id, name, type, amount, cur, cat, note, freq, every_n, anchor_day,
            start_date, end_date, next_date, active) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [r.id, r.name, r.type, r.amount, r.cur, r.cat, r.note, r.freq, r.every, r.anchorDay, r.startDate, r.endDate, r.nextDate, r.active]);
        }
        for (const l of loans) {
          run(`INSERT INTO loans (id, person, dir, amount, cur, date, due_date, note, entry_id, created_at)
            VALUES (?,?,?,?,?,?,?,?,?,?)`,
          [l.id, l.person, l.dir, l.amount, l.cur, l.date, l.dueDate, l.note, l.entryId, l.createdAt]);
          for (const p of l.payments) {
            run(`INSERT INTO loan_payments (id, loan_id, date, amount, note, entry_id, created_at) VALUES (?,?,?,?,?,?,?)`,
              [p.id, l.id, p.date, p.amount, p.note, p.entryId, p.createdAt]);
          }
        }
        writeSettings(settings);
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
      const id = input.id && /^[0-9a-f-]{36}$/i.test(input.id) ? input.id : crypto.randomUUID();
      const changed = await run(`INSERT OR IGNORE INTO entries
        (id, date, time, type, amount, cur, cat, note, source, bank, counterparty, ref, recurring_id, dedupe_key)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, e.date, e.time ?? null, e.type, roundAmount(e.amount, e.cur), e.cur, e.cat, e.note, meta.source || 'manual',
        meta.bank ?? null, meta.counterparty ? str(meta.counterparty, 80) : null, meta.ref ? str(meta.ref, 60) : null,
        meta.recurringId ?? null, meta.dedupeKey ?? null]);
      if (changed === 0) return null;
      return this.getEntry(id);
    },
    async updateEntry(id, input) {
      const old = await this.getEntry(id);
      if (!old) return null;
      const e = { ...old, ...cleanEntry(input, { partial: true }) };
      await run(`UPDATE entries SET date=?, time=?, type=?, amount=?, cur=?, cat=?, note=?, updated_at=${NOW} WHERE id=?`,
        [e.date, e.time, e.type, roundAmount(e.amount, e.cur), e.cur, e.cat, e.note, id]);
      return this.getEntry(id);
    },
    async deleteEntry(id) {
      return (await run('DELETE FROM entries WHERE id = ?', [id])) > 0;
    },
    async lastCategoryFor(counterparty, type) {
      const r = await q(`SELECT cat FROM entries WHERE counterparty = ? AND type = ? ORDER BY updated_at DESC, created_at DESC LIMIT 1`, [counterparty, type]);
      return r[0]?.cat || null;
    },
    async entryExistsWithKey(key) {
      return (await q('SELECT 1 FROM entries WHERE dedupe_key = ? LIMIT 1', [key])).length > 0;
    },

    /* ---------- bank alerts ---------- */
    async createAlert({ rawText, channel, status, reasons = [], parsed = null, entryId = null, dedupeKey = null }) {
      const id = crypto.randomUUID();
      await run('INSERT INTO alerts (id, raw_text, channel, status, reasons, parsed, entry_id, dedupe_key) VALUES (?,?,?,?,?,?,?,?)',
        [id, String(rawText).slice(0, 4000), channel, status, reasons.join('\n').slice(0, 400), parsed ? JSON.stringify(parsed) : null, entryId, dedupeKey]);
      return this.getAlert(id);
    },
    async getAlert(id) {
      return mapAlert((await q('SELECT * FROM alerts WHERE id = ?', [id]))[0]);
    },
    async listAlerts({ status, limit = 50 } = {}) {
      const rows = status
        ? await q('SELECT * FROM alerts WHERE status = ? ORDER BY received_at DESC LIMIT ?', [status, limit])
        : await q('SELECT * FROM alerts ORDER BY received_at DESC LIMIT ?', [limit]);
      return rows.map(mapAlert);
    },
    async pendingAlertWithKey(key) {
      return (await q(`SELECT 1 FROM alerts WHERE dedupe_key = ? AND status = 'pending' LIMIT 1`, [key])).length > 0;
    },
    async setAlertStatus(id, status, entryId = null) {
      await run('UPDATE alerts SET status = ?, entry_id = COALESCE(?, entry_id) WHERE id = ?', [status, entryId, id]);
      return this.getAlert(id);
    },
    async alertForEntry(entryId) {
      return mapAlert((await q('SELECT * FROM alerts WHERE entry_id = ? ORDER BY received_at DESC LIMIT 1', [entryId]))[0]);
    },
    async countPendingAlerts() {
      return (await q(`SELECT COUNT(*) AS n FROM alerts WHERE status = 'pending'`))[0].n;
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
    // The loan a money in/out entry belongs to, if it was logged by one.
    async loanForEntry(entryId) {
      const r = (await q(`SELECT l.id, l.person, l.dir FROM loans l WHERE l.entry_id = ?
        UNION SELECT l.id, l.person, l.dir FROM loan_payments p JOIN loans l ON l.id = p.loan_id WHERE p.entry_id = ? LIMIT 1`, [entryId, entryId]))[0];
      return r ? { id: r.id, person: r.person, dir: r.dir } : null;
    },

    /* ---------- settings ---------- */
    async getSettings() { return readSettings(); },
    async updateSettings(patch) {
      writeSettings(patch);
      return readSettings();
    },
  };
}
