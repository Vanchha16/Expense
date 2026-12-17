// In-browser version of server/src/repo.js for the preview that runs inside claude.ai.
// Same async methods, kept in memory and saved one document per item to the viewer's private
// claude.ai storage (db collection data/users/<id>), or to localStorage when that is unavailable.
import { cleanEntry, roundAmount, ValidationError } from '@server/model.js';
import { isHm } from '@server/time.js';
import { backupCounts, makeBackup } from '@server/backup.js';
import { normalizeAlertBank } from '@server/alerts.js';

const SETTINGS_DEFAULTS = { rate: 0, defaultCur: 'USD', autoLogAlerts: true, shortcutEnabled: true, summaryEnabled: true, summaryTime: '00:00', lastSummaryDate: '' };
const LS_KEY = 'mt.preview.v1';
const now = () => new Date().toISOString();
const uuid = () => globalThis.crypto.randomUUID();
const copy = (o) => (o == null ? o : JSON.parse(JSON.stringify(o)));

export function createStore() {
  const S = { entries: new Map(), alerts: new Map(), recurring: new Map(), loans: new Map(), settings: { ...SETTINGS_DEFAULTS } };
  let col = null;          // claude.ai db collection, once connected
  let mode = 'device';     // 'account' | 'device'
  let alertWrites = Promise.resolve();
  const listeners = new Set();

  const docId = (kind, id) => `${kind}-${id}`;
  const snapshot = () => ({
    entries: [...S.entries.values()], alerts: [...S.alerts.values()], recurring: [...S.recurring.values()],
    loans: [...S.loans.values()], settings: S.settings,
  });
  const saveLocal = () => {
    try { localStorage.setItem(LS_KEY, JSON.stringify(snapshot())); } catch { /* storage may be unavailable */ }
  };
  const persist = (kind, item, id) => {
    if (col) {
      const ref = col.doc(kind === 'settings' ? 'settings' : docId(kind, id));
      (item == null ? ref.delete() : ref.set(copy(item))).catch(() => { mode = 'device'; saveLocal(); listeners.forEach((f) => f()); });
    } else saveLocal();
  };
  const loadFrom = ({ entries = [], alerts = [], recurring = [], loans = [], settings = {} }) => {
    S.loans = new Map(loans.map((l) => [l.id, l]));
    S.entries = new Map(entries.map((e) => [e.id, e]));
    S.alerts = new Map(alerts.map((a) => [a.id, a]));
    S.recurring = new Map(recurring.map((r) => [r.id, r]));
    S.settings = { ...SETTINGS_DEFAULTS, ...settings };
  };

  /** Loads saved data. Resolves once data is in memory (or nothing could be loaded within 10 s). */
  async function open() {
    try { const v = JSON.parse(localStorage.getItem(LS_KEY) || 'null'); if (v) loadFrom(v); } catch { /* ignore */ }
    const c = window.claude;
    if (!c?.use) return mode;
    let db = null, id = null;
    try {
      const [d, u] = await Promise.all([c.use('db'), c.use('user')]);
      db = d; id = u ? await u.id() : null;
    } catch { /* not available */ }
    if (!db || !id) return mode;
    try { col = db.collection('data/users/' + id); } catch { col = null; return mode; }
    return new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; clearTimeout(timer); resolve(mode); } };
      const timer = setTimeout(finish, 10000);
      col.onSnapshot((snap) => {
        if (snap.metadata?.fromCache) return;
        const v = { entries: [], alerts: [], recurring: [], loans: [], settings: {} };
        for (const d of snap.docs) {
          const data = d.data();
          if (d.id === 'settings') v.settings = data;
          else if (d.id.startsWith('entry-')) v.entries.push(data);
          else if (d.id.startsWith('alert-')) v.alerts.push(data);
          else if (d.id.startsWith('repeat-')) v.recurring.push(data);
          else if (d.id.startsWith('loan-')) v.loans.push(data);
        }
        loadFrom(v);
        mode = 'account';
        listeners.forEach((f) => f());
        finish();
      }, () => { col = null; finish(); });
    });
  }

  const sortEntries = (a, b) => b.date.localeCompare(a.date) || (b.time || '99:99').localeCompare(a.time || '99:99') || b.createdAt.localeCompare(a.createdAt);

  const repo = {
    async exportBackup() { return makeBackup(copy(snapshot())); },
    async restoreBackup(data) {
      if (col) throw new ValidationError('Open Settings in the server app to restore an account backup.');
      const restored = { ...data, settings: { ...data.settings, lastSummaryDate: S.settings.lastSummaryDate } };
      try {
        localStorage.setItem(LS_KEY, JSON.stringify(restored));
      } catch {
        throw new ValidationError('This browser could not save the backup. Try restoring it in the server app.');
      }
      loadFrom(restored);
      return backupCounts(data);
    },

    /* ---------- entries ---------- */
    async listEntries({ from, to } = {}) {
      return copy([...S.entries.values()].filter((e) => (!from || e.date >= from) && (!to || e.date <= to)).sort(sortEntries));
    },
    async getEntry(id) { return copy(S.entries.get(id) || null); },
    async createEntry(input, meta = {}) {
      const e = cleanEntry(input);
      if (meta.dedupeKey && [...S.entries.values()].some((x) => x.dedupeKey === meta.dedupeKey)) return null;
      const id = input.id && /^[0-9a-f-]{36}$/i.test(input.id) ? input.id : uuid();
      if (S.entries.has(id)) return null;
      const t = now();
      const row = {
        id, date: e.date, time: e.time ?? null, type: e.type, amount: roundAmount(e.amount, e.cur), cur: e.cur, cat: e.cat, note: e.note,
        source: meta.source || 'manual', bank: meta.bank ?? null, counterparty: meta.counterparty ? String(meta.counterparty).slice(0, 80) : null,
        ref: meta.ref ? String(meta.ref).slice(0, 60) : null, recurringId: meta.recurringId ?? null, dedupeKey: meta.dedupeKey ?? null,
        createdAt: t, updatedAt: t,
      };
      S.entries.set(id, row); persist('entry', row, id);
      return copy(row);
    },
    async updateEntry(id, input) {
      const old = S.entries.get(id);
      if (!old) return null;
      const e = { ...old, ...cleanEntry(input, { partial: true }), updatedAt: now() };
      e.amount = roundAmount(e.amount, e.cur);
      S.entries.set(id, e); persist('entry', e, id);
      return copy(e);
    },
    async deleteEntry(id) {
      if (!S.entries.delete(id)) return false;
      persist('entry', null, id); return true;
    },
    async lastCategoryFor(counterparty, type) {
      const hits = [...S.entries.values()].filter((e) => e.counterparty === counterparty && e.type === type && e.cat !== 'Loan' && e.cat !== 'Own transfer').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      return hits[0]?.cat || null;
    },
    async entryExistsWithKey(key) { return [...S.entries.values()].some((e) => e.dedupeKey === key); },

    /* ---------- alerts ---------- */
    withAlertWrite(action) {
      const result = alertWrites.then(() => action(repo));
      alertWrites = result.catch(() => {});
      return result;
    },
    async createAlert({ rawText, channel, status, reasons = [], parsed = null, entryId = null, dedupeKey = null }) {
      const a = { id: uuid(), rawText: String(rawText).slice(0, 4000), channel, status, reasons, parsed: copy(parsed), entryId, dedupeKey, receivedAt: now() };
      S.alerts.set(a.id, a); persist('alert', a, a.id);
      return copy(a);
    },
    async getAlert(id) { return copy(S.alerts.get(id) || null); },
    async listAlerts({ status, bank, limit = 50 } = {}) {
      return copy([...S.alerts.values()]
        .filter((a) => (!status || a.status === status) && (!bank || normalizeAlertBank(S.entries.get(a.entryId)?.bank) === bank))
        .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt) || b.id.localeCompare(a.id)).slice(0, limit));
    },
    async pendingAlertWithKey(key) { return [...S.alerts.values()].some((a) => a.dedupeKey === key && a.status === 'pending'); },
    async alertExistsWithKey(key) { return [...S.alerts.values()].some((a) => a.dedupeKey === key); },
    async setAlertStatus(id, status, entryId = null) {
      const a = S.alerts.get(id);
      if (!a) return null;
      a.status = status; if (entryId) a.entryId = entryId;
      persist('alert', a, id); return copy(a);
    },
    async alertForEntry(entryId) {
      return copy([...S.alerts.values()].filter((a) => a.entryId === entryId).sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))[0] || null);
    },
    async countPendingAlerts() { return [...S.alerts.values()].filter((a) => a.status === 'pending').length; },

    /* ---------- repeat payments ---------- */
    async listRecurring() {
      return copy([...S.recurring.values()].sort((a, b) => (b.active - a.active) || ((a.nextDate == null) - (b.nextDate == null))
        || String(a.nextDate).localeCompare(String(b.nextDate)) || a.name.localeCompare(b.name)));
    },
    async getRecurring(id) { return copy(S.recurring.get(id) || null); },
    async saveRecurring(r) {
      const row = { ...r, amount: roundAmount(r.amount, r.cur), endDate: r.endDate || null, nextDate: r.nextDate || null, active: !!r.active };
      S.recurring.set(r.id, row); persist('repeat', row, r.id); return copy(row);
    },
    async setRecurringNext(id, nextDate) {
      const r = S.recurring.get(id);
      if (r) { r.nextDate = nextDate; persist('repeat', r, id); }
    },
    async deleteRecurring(id) {
      if (!S.recurring.delete(id)) return false;
      persist('repeat', null, id); return true;
    },

    /* ---------- loans (payments kept inside each loan) ---------- */
    async listLoans() { return copy([...S.loans.values()].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt))); },
    async getLoan(id) { return copy(S.loans.get(id) || null); },
    async insertLoan(l) { const row = { ...l, createdAt: now(), payments: [] }; S.loans.set(l.id, row); persist('loan', row, l.id); },
    async updateLoan(id, l) { const row = { ...S.loans.get(id), ...l }; S.loans.set(id, row); persist('loan', row, id); },
    async deleteLoan(id) { if (!S.loans.delete(id)) return false; persist('loan', null, id); return true; },
    async insertLoanPayment(loanId, p) {
      const l = S.loans.get(loanId); if (!l) return;
      l.payments = [...l.payments, { ...p, createdAt: now() }].sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt));
      persist('loan', l, loanId);
    },
    async deleteLoanPayment(loanId, id) {
      const l = S.loans.get(loanId); if (!l) return false;
      const n = l.payments.length; l.payments = l.payments.filter((p) => p.id !== id);
      persist('loan', l, loanId); return l.payments.length < n;
    },
    async relinkLoanEntry(fromId, toId) {
      for (const l of S.loans.values()) {
        let changed = false;
        if (l.entryId === fromId) { l.entryId = toId; changed = true; }
        for (const p of l.payments) if (p.entryId === fromId) { p.entryId = toId; changed = true; }
        if (changed) persist('loan', l, l.id);
      }
    },
    async loanForEntry(entryId) {
      for (const l of S.loans.values()) if (l.entryId === entryId || l.payments.some((p) => p.entryId === entryId)) return { id: l.id, person: l.person, dir: l.dir };
      return null;
    },

    /* ---------- settings ---------- */
    async getSettings() { return { ...S.settings }; },
    async updateSettings(patch) {
      const s = { ...S.settings };
      if (patch.rate !== undefined) { const r = Number(String(patch.rate).replace(/[,\s]/g, '')); s.rate = Number.isFinite(r) && r > 0 && r < 1e6 ? r : 0; }
      if (patch.defaultCur !== undefined) s.defaultCur = patch.defaultCur === 'KHR' ? 'KHR' : 'USD';
      if (patch.autoLogAlerts !== undefined) s.autoLogAlerts = !!patch.autoLogAlerts;
      if (patch.shortcutEnabled !== undefined) s.shortcutEnabled = !!patch.shortcutEnabled;
      if (patch.summaryEnabled !== undefined) s.summaryEnabled = !!patch.summaryEnabled;
      if (patch.summaryTime !== undefined) { if (!isHm(patch.summaryTime)) throw new ValidationError('summaryTime must be HH:MM'); s.summaryTime = patch.summaryTime; }
      if (patch.lastSummaryDate !== undefined) s.lastSummaryDate = String(patch.lastSummaryDate);
      S.settings = s; persist('settings', s);
      return { ...s };
    },
  };

  return { repo, open, get mode() { return mode; }, get canRestoreBackup() { return !col; }, onChange: (f) => listeners.add(f) };
}
