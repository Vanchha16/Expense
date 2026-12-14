import { addDays, addMonths, isYmd } from './time.js';
import { ValidationError, roundAmount } from './model.js';

const FREQS = ['daily', 'weekly', 'monthly', 'yearly'];

export function advance(date, freq, every, anchorDay) {
  switch (freq) {
    case 'daily': return addDays(date, every);
    case 'weekly': return addDays(date, 7 * every);
    case 'monthly': return addMonths(date, every, anchorDay);
    case 'yearly': return addMonths(date, 12 * every, anchorDay);
    default: throw new Error('bad freq');
  }
}

// First scheduled date on or after `from`.
export function firstOnOrAfter(r, from) {
  let d = r.startDate;
  for (let i = 0; d < from && i < 20000; i++) d = advance(d, r.freq, r.every, r.anchorDay);
  return d;
}

export function cleanRecurring(input, existing, today) {
  const r = { ...(existing || {}), ...input };
  const name = String(r.name ?? '').trim().slice(0, 60);
  if (!name) throw new ValidationError('Give the repeat payment a name');
  if (!['in', 'out'].includes(r.type)) throw new ValidationError('type must be "in" or "out"');
  if (!['USD', 'KHR'].includes(r.cur)) throw new ValidationError('cur must be "USD" or "KHR"');
  const amount = Number(typeof r.amount === 'string' ? r.amount.replace(/[,\s$៛]/g, '') : r.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount >= 1e12) throw new ValidationError('amount must be a number above 0');
  if (!FREQS.includes(r.freq)) throw new ValidationError('freq must be daily, weekly, monthly or yearly');
  const every = Math.floor(Number(r.every ?? 1));
  if (!(every >= 1 && every <= 365)) throw new ValidationError('every must be between 1 and 365');
  if (!isYmd(r.startDate)) throw new ValidationError('startDate must be YYYY-MM-DD');
  const endDate = r.endDate ? String(r.endDate) : null;
  if (endDate && (!isYmd(endDate) || endDate < r.startDate)) throw new ValidationError('endDate must be on or after startDate');

  const out = {
    id: existing?.id || globalThis.crypto.randomUUID(),
    name, type: r.type, amount: roundAmount(amount, r.cur), cur: r.cur,
    cat: String(r.cat ?? '').trim().slice(0, 40) || 'Other', note: String(r.note ?? '').trim().slice(0, 140),
    freq: r.freq, every, anchorDay: Number(r.startDate.slice(8, 10)), startDate: r.startDate, endDate,
    active: r.active === undefined ? true : !!r.active,
  };
  const scheduleChanged = !existing || ['freq', 'every', 'startDate', 'endDate'].some((k) => existing[k] !== out[k])
    || (out.active && !existing.active);
  // New or rescheduled items start from today: past dates are not back-filled.
  let next = scheduleChanged ? firstOnOrAfter(out, today) : existing.nextDate;
  if (next && endDate && next > endDate) next = null;
  out.nextDate = next;
  return out;
}

// Adds every repeat payment that is due on or before `today`. Safe to call often: each
// occurrence has a dedupe key, so it can never be added twice.
export async function runDueRecurring(repo, today) {
  const created = [];
  for (const r of await repo.listRecurring()) {
    if (!r.active || !r.nextDate || r.nextDate > today) continue;
    let next = r.nextDate;
    for (let i = 0; next && next <= today && i < 400; i++) {
      if (r.endDate && next > r.endDate) { next = null; break; }
      const e = await repo.createEntry(
        { type: r.type, amount: r.amount, cur: r.cur, cat: r.cat, note: r.note || r.name, date: next },
        { source: 'repeat', recurringId: r.id, dedupeKey: `repeat:${r.id}:${next}` },
      );
      if (e) created.push(e);
      next = advance(next, r.freq, r.every, r.anchorDay);
    }
    if (next && r.endDate && next > r.endDate) next = null;
    await repo.setRecurringNext(r.id, next);
  }
  return created;
}
