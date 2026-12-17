import { markOwnTransfer } from './ownTransfer.js';
import { absorbHandTwin, convert, matchLoanPayback, openLentLoans } from './loans.js';
import { dedupeKey, detectBank, normalize, parseBankAlert } from './bankAlert.js';
import { pickCategory } from './categorize.js';
import { cleanEntry, roundAmount, ValidationError } from './model.js';
import { isYmd, localNow } from './time.js';

const REVIEW_PAGE_SIZE = 50;
const BANK_NAMES = new Map([['wing', 'Wing'], ['aba', 'ABA'], ['acleda', 'ACLEDA']]);

export function normalizeAlertBank(value) {
  return typeof value === 'string' ? value.trim().toLowerCase().replace(/ bank$/, '') : '';
}

function readBankFilter(value) {
  if (value === undefined) return undefined;
  const bank = normalizeAlertBank(value);
  if (!BANK_NAMES.has(bank)) throw new ValidationError('Choose Wing, ABA, or ACLEDA.');
  return bank;
}

export function sourceBankForIngest(value, text) {
  if (value !== undefined) return BANK_NAMES.get(readBankFilter(value));
  // Earlier iPhone shortcuts put the source bank on a line of its own.
  return BANK_NAMES.get(normalizeAlertBank(normalize(text).split('\n', 1)[0]));
}

export function notificationDateForIngest(value) {
  if (value === undefined) return undefined;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
      && isYmd(value.slice(0, 10))) {
    const day = value.slice(0, 10);
    const calendarDate = new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10);
    const date = new Date(value);
    if (calendarDate === day && Number.isFinite(date.getTime())) return date;
  }
  throw new ValidationError('notificationAt must be an ISO 8601 date and time with a time zone.');
}

export function approvalFields(alert) {
  const parsed = alert.parsed;
  if (!parsed || (parsed.ok !== true && !String(parsed.dedupeKey || '').startsWith('statement:wing:'))) return null;
  try {
    const fields = cleanEntry({ ...parsed, note: parsed.counterparty || '' });
    return roundAmount(fields.amount, fields.cur) > 0 ? fields : null;
  } catch (error) {
    if (error instanceof ValidationError) return null;
    throw error;
  }
}

async function getReview(repo, bank) {
  const alerts = await repo.listAlerts({ status: 'pending', limit: Number.MAX_SAFE_INTEGER });
  const pending = bank ? alerts.filter((a) => normalizeAlertBank(a.parsed?.bank) === bank) : alerts;
  const ready = new Map();
  for (const alert of pending) {
    const fields = approvalFields(alert);
    if (fields) ready.set(alert.id, { alert, fields });
  }
  // Only ready alerts affect the snapshot. Revalidate it before any bulk write.
  const fingerprint = [...ready.keys()].sort().map((id) => {
    const { alert, fields } = ready.get(id);
    const { bank, counterparty, ref, dedupeKey } = alert.parsed;
    return [id, fields, bank, counterparty, ref, alert.dedupeKey ?? dedupeKey];
  });
  const bytes = new TextEncoder().encode(JSON.stringify(bank ? [bank, fingerprint] : fingerprint));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  const snapshot = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return { pending, ready, snapshot };
}

export async function listAlertReview(repo, requestedPage, requestedBank) {
  const bank = readBankFilter(requestedBank);
  const { pending, ready, snapshot } = await getReview(repo, bank);
  const pages = Math.max(1, Math.ceil(pending.length / REVIEW_PAGE_SIZE));
  const requested = Number(requestedPage);
  const page = Number.isSafeInteger(requested) ? Math.max(1, Math.min(pages, requested)) : 1;
  const start = (page - 1) * REVIEW_PAGE_SIZE;
  const alerts = pending.slice(start, start + REVIEW_PAGE_SIZE).map((alert) => ({ ...alert, canApprove: ready.has(alert.id) }));
  return { alerts, page, pages, pendingCount: pending.length, readyCount: ready.size, snapshot, bank };
}

export async function approveAlerts(repo, body) {
  const { all, ids, snapshot, bank: requestedBank } = body || {};
  const bank = readBankFilter(requestedBank);
  const validSelection = Array.isArray(ids) && ids.length > 0 && ids.every((id) => typeof id === 'string' && id.length > 0);
  if (typeof snapshot !== 'string' || !/^[a-f0-9]{64}$/.test(snapshot)
      || (all === true ? ids !== undefined : all !== undefined || !validSelection)) {
    throw new ValidationError('Choose all ready transactions or select specific transactions.');
  }
  const approve = async (store) => {
    const current = await getReview(store, bank);
    if (snapshot !== current.snapshot) return { error: 'The review list changed. Check the latest transactions and try again.' };
    const targets = all ? [...current.ready.keys()] : [...new Set(ids)];
    if (targets.some((id) => !current.ready.has(id))) throw new ValidationError('Select only transactions ready to approve.');
    const result = { approved: 0, duplicates: 0 };
    for (const id of targets) {
      const response = await acceptAlert(store, id, current.ready.get(id).fields);
      if (response?.entry) result.approved++;
      else if (response?.alert.status === 'duplicate') result.duplicates++;
    }
    return result;
  };
  return repo.withAlertWrite ? repo.withAlertWrite(approve) : approve(repo);
}

export async function listAlertsWithEntries(repo, { status: requestedStatus, limit, bank: requestedBank }) {
  const status = ['pending', 'logged', 'dismissed', 'duplicate'].includes(requestedStatus) ? requestedStatus : undefined;
  const bank = readBankFilter(requestedBank);
  if (bank && status !== 'logged') throw new ValidationError('Use a bank filter with logged alerts or the review list.');
  const alerts = await repo.listAlerts({ status, bank, limit: Math.min(Number(limit) || 50, 200) });
  // Logged alerts carry the saved payment, including any corrections made during review.
  for (const alert of alerts) if (alert.entryId) alert.entry = await repo.getEntry(alert.entryId);
  return alerts.filter((a) => !a.entryId || a.entry || a.status !== 'logged');
}

// A phone notification with no amount and no reference (a promotion, a login notice, a bare bank name) is not a payment.
export function isNoiseNotification(text, { tz, sourceBank } = {}) {
  const raw = String(text ?? '').trim();
  if (!raw) return true;
  const p = parseBankAlert(raw, { today: localNow(tz).date, sourceBank });
  return p.amount == null && !p.ref;
}

/**
 * Takes one alert message from Telegram, an SMS forwarder or the paste box.
 * Returns { status: 'logged' | 'pending' | 'duplicate', entry?, alert?, parsed }.
 */
export async function ingestAlert(repo, { text, channel, receivedAt = new Date(), tz, sourceBank, notificationAt }) {
  const raw = String(text ?? '').trim();
  if (!raw) return { status: 'ignored', parsed: null };
  const now = localNow(tz);
  const msg = localNow(tz, notificationAt ?? receivedAt);
  const parsed = parseBankAlert(raw, { today: now.date, messageDate: msg.date, messageTime: msg.time, sourceBank });
  if (notificationAt && !parsed.ref) {
    parsed.dedupeKey = dedupeKey(raw, parsed.bank, null, notificationAt.toISOString());
    return repo.withAlertWrite((store) => saveAlert(store, raw, parsed, channel, sourceBank, true));
  }
  return saveAlert(repo, raw, parsed, channel, sourceBank, false);
}

// A failed match must never stop the alert from being logged.
async function tryLoanPayback(repo, entry) {
  try { return await matchLoanPayback(repo, entry, entry.date); } catch { return null; }
}

// The same money logged by hand first: the loan takes the bank's entry instead of counting it twice.
async function tryHandTwin(repo, entry) {
  try { return await absorbHandTwin(repo, entry, entry.date); } catch { return null; }
}

// Who this money in could be from: open loans in its currency first, then (with your rate) the other currency.
async function tryLoanOptions(repo, entry) {
  try {
    const { rate } = await repo.getSettings();
    const open = (await openLentLoans(repo, null, entry.date)).filter((l) => l.cur === entry.cur || convert(1, entry.cur, l.cur, rate) != null);
    open.sort((a, b) => (a.cur !== entry.cur) - (b.cur !== entry.cur));
    return open.slice(0, 4).map((l) => ({ id: l.id, person: l.person, left: l.left, cur: l.cur }));
  } catch { return []; }
}

async function saveAlert(repo, raw, parsed, channel, sourceBank, isNotification) {
  const seen = isNotification ? await repo.alertExistsWithKey(parsed.dedupeKey) : await repo.pendingAlertWithKey(parsed.dedupeKey);
  if (seen || await repo.entryExistsWithKey(parsed.dedupeKey)) {
    return { status: 'duplicate', parsed };
  }
  if (sourceBank && parsed.ref) {
    // A repeat delivery may already be filed under the bank inferred by older versions.
    const formerKey = dedupeKey(raw, detectBank(normalize(raw)), parsed.ref);
    if (formerKey !== parsed.dedupeKey && await repo.hasImportedAlert(formerKey, raw)) {
      return { status: 'duplicate', parsed };
    }
  }

  const settings = await repo.getSettings();
  const cat = parsed.type
    ? await pickCategory({ type: parsed.type, counterparty: parsed.counterparty, text: raw }, (c, t) => repo.lastCategoryFor(c, t))
    : 'Other';
  const suggestion = { ...parsed, cat };

  if (parsed.ok && settings.autoLogAlerts) {
    const entry = await repo.createEntry(
      { type: parsed.type, amount: parsed.amount, cur: parsed.cur, date: parsed.date, time: parsed.time, cat, note: parsed.counterparty || '' },
      { source: 'bank', bank: parsed.bank, counterparty: parsed.counterparty, ref: parsed.ref, dedupeKey: parsed.dedupeKey },
    );
    if (!entry) return { status: 'duplicate', parsed };
    const alert = await repo.createAlert({ rawText: raw, channel, status: 'logged', parsed: suggestion, entryId: entry.id, dedupeKey: parsed.dedupeKey });
    const ownTransfer = await markOwnTransfer(repo, entry);
    const handTwin = ownTransfer ? null : await tryHandTwin(repo, entry);
    const loan = ownTransfer || handTwin ? null : await tryLoanPayback(repo, entry);
    // Money in that matched no loan: the bot can ask whether it is a payback from one of the open loans.
    const loanOptions = ownTransfer || handTwin || loan || entry.type !== 'in' ? [] : await tryLoanOptions(repo, entry);
    const changed = ownTransfer || handTwin || loan;
    return { status: 'logged', entry: changed ? await repo.getEntry(entry.id) : entry, alert, parsed, ownTransfer, handTwin, loan, loanOptions };
  }

  const reasons = parsed.ok ? ['Auto-logging is turned off, so every alert waits here'] : parsed.reasons;
  const alert = await repo.createAlert({ rawText: raw, channel, status: 'pending', reasons, parsed: suggestion, dedupeKey: parsed.dedupeKey });
  return { status: 'pending', alert, parsed };
}

// Turns a reviewed alert into an entry, using the fields the person checked or corrected.
export async function acceptAlert(repo, id, fields) {
  const alert = await repo.getAlert(id);
  if (!alert) return null;
  if (alert.status !== 'pending') return { alert, entry: null };
  const p = alert.parsed || {};
  const counterparty = fields.counterparty ?? p.counterparty ?? null;
  const entry = await repo.createEntry(fields, { source: 'bank', bank: p.bank, counterparty, ref: p.ref, dedupeKey: alert.dedupeKey ?? p.dedupeKey });
  const updated = await repo.setAlertStatus(id, entry ? 'logged' : 'duplicate', entry?.id);
  const ownTransfer = entry ? await markOwnTransfer(repo, entry) : null;
  const handTwin = entry && !ownTransfer ? await tryHandTwin(repo, entry) : null;
  const loan = entry && !ownTransfer && !handTwin ? await tryLoanPayback(repo, entry) : null;
  return { alert: updated, entry: ownTransfer || handTwin || loan ? await repo.getEntry(entry.id) : entry, ownTransfer, handTwin, loan };
}
