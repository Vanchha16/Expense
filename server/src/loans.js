// Loans: money you lent to someone (they owe you) or borrowed from someone (you owe them),
// with partial paybacks. Lending and paying back can also be logged as money in/out, so your
// cash totals stay right. Browser-safe: the phone preview uses this file too.
import { ValidationError, roundAmount } from './model.js';
import { isYmd } from './time.js';
import { fmt } from './format.js';

const str = (v, max) => String(v ?? '').trim().slice(0, max);
const uuid = () => globalThis.crypto.randomUUID();
const EPS = { USD: 0.005, KHR: 0.5 };

function cleanAmount(v) {
  const a = Number(typeof v === 'string' ? v.replace(/[,\s$៛]/g, '') : v);
  if (!Number.isFinite(a) || a <= 0 || a >= 1e12) throw new ValidationError('amount must be a number above 0');
  return a;
}

export function cleanLoan(input, existing = null) {
  const v = { ...existing, ...input };
  const person = str(v.person, 60);
  if (!person) throw new ValidationError('Who is it? Type a name.');
  if (!['lent', 'borrowed'].includes(v.dir)) throw new ValidationError('dir must be "lent" or "borrowed"');
  if (!['USD', 'KHR'].includes(v.cur)) throw new ValidationError('cur must be "USD" or "KHR"');
  if (!isYmd(v.date)) throw new ValidationError('date must be YYYY-MM-DD');
  const dueDate = v.dueDate || null;
  if (dueDate && !isYmd(dueDate)) throw new ValidationError('dueDate must be YYYY-MM-DD');
  if (dueDate && dueDate < v.date) throw new ValidationError('The pay-back date is before the loan date.');
  return { person, dir: v.dir, cur: v.cur, amount: roundAmount(cleanAmount(v.amount), v.cur), date: v.date, dueDate, note: str(v.note, 140) };
}

/** Adds paid, left, settled and overdue days to a loan from the repo. */
export function withStatus(loan, today) {
  if (!loan) return loan;
  const paid = roundAmount(loan.payments.reduce((s, p) => s + p.amount, 0), loan.cur);
  const left = Math.max(0, roundAmount(loan.amount - paid, loan.cur));
  const settled = left < EPS[loan.cur];
  const overdueDays = !settled && loan.dueDate && today && loan.dueDate < today
    ? Math.round((Date.parse(today) - Date.parse(loan.dueDate)) / 864e5) : 0;
  return { ...loan, paid, left, settled, overdueDays };
}

const lentNote = (l) => (l.dir === 'lent' ? `Lent to ${l.person}` : `Borrowed from ${l.person}`);
const backNote = (l) => (l.dir === 'lent' ? `Paid back by ${l.person}` : `Paid back to ${l.person}`);

export async function createLoan(repo, input, today) {
  const l = cleanLoan(input);
  const id = uuid();
  let entryId = null;
  if (input.logMoney) {
    const e = await repo.createEntry({ type: l.dir === 'lent' ? 'out' : 'in', amount: l.amount, cur: l.cur, date: l.date, cat: 'Loan', note: lentNote(l) },
      { source: 'manual', counterparty: l.person });
    entryId = e?.id || null;
  }
  await repo.insertLoan({ id, ...l, entryId });
  return withStatus(await repo.getLoan(id), today);
}

export async function updateLoan(repo, id, input, today) {
  const old = await repo.getLoan(id);
  if (!old) return null;
  const l = cleanLoan(input, old);
  const paid = old.payments.reduce((s, p) => s + p.amount, 0);
  if (l.cur !== old.cur && old.payments.length) throw new ValidationError('Remove the paybacks before changing the currency.');
  if (l.amount + EPS[l.cur] < paid) throw new ValidationError(`${fmt(paid, l.cur)} is already paid back, so the amount can't be less than that.`);
  await repo.updateLoan(id, l);
  // Keep the money in/out entry it made in step, if it still exists.
  if (old.entryId && (await repo.getEntry(old.entryId))) {
    await repo.updateEntry(old.entryId, { type: l.dir === 'lent' ? 'out' : 'in', amount: l.amount, cur: l.cur, date: l.date, note: lentNote(l) });
  }
  return withStatus(await repo.getLoan(id), today);
}

export async function deleteLoan(repo, id) {
  const old = await repo.getLoan(id);
  if (!old) return false;
  for (const eid of [old.entryId, ...old.payments.map((p) => p.entryId)]) if (eid) await repo.deleteEntry(eid);
  return repo.deleteLoan(id);
}

export async function addPayment(repo, loanId, input, today) {
  const loan = withStatus(await repo.getLoan(loanId), today);
  if (!loan) return null;
  if (loan.settled) throw new ValidationError('This loan is already paid back.');
  const amount = roundAmount(cleanAmount(input.amount), loan.cur);
  if (amount > loan.left + EPS[loan.cur]) throw new ValidationError(`Only ${fmt(loan.left, loan.cur)} is left to pay back.`);
  const date = input.date || today;
  if (!isYmd(date)) throw new ValidationError('date must be YYYY-MM-DD');
  const note = str(input.note, 140);
  let entryId = null;
  if (input.logMoney) {
    const e = await repo.createEntry({ type: loan.dir === 'lent' ? 'in' : 'out', amount, cur: loan.cur, date, cat: 'Loan', note: note || backNote(loan) },
      { source: 'manual', counterparty: loan.person });
    entryId = e?.id || null;
  }
  await repo.insertLoanPayment(loanId, { id: uuid(), date, amount, note, entryId });
  return withStatus(await repo.getLoan(loanId), today);
}

export async function deletePayment(repo, loanId, paymentId, today) {
  const loan = await repo.getLoan(loanId);
  const p = loan?.payments.find((x) => x.id === paymentId);
  if (!p) return null;
  if (p.entryId) await repo.deleteEntry(p.entryId);
  await repo.deleteLoanPayment(loanId, paymentId);
  return withStatus(await repo.getLoan(loanId), today);
}

export async function listLoans(repo, today) {
  const order = (a, b) => (a.settled - b.settled) || (b.overdueDays - a.overdueDays)
    || String(a.dueDate || '9999').localeCompare(String(b.dueDate || '9999')) || b.date.localeCompare(a.date);
  return (await repo.listLoans()).map((l) => withStatus(l, today)).sort(order);
}

/** What is still owed, per currency: { owedToMe: {USD, KHR}, iOwe: {USD, KHR} }. */
export function loanTotals(loans) {
  const t = { owedToMe: { USD: 0, KHR: 0 }, iOwe: { USD: 0, KHR: 0 } };
  for (const l of loans) if (!l.settled) t[l.dir === 'lent' ? 'owedToMe' : 'iOwe'][l.cur] += l.left;
  return t;
}

/** Short lines for the daily summary and the Telegram /loans command. */
export function loanLines(loans, today, { all = false } = {}) {
  const open = loans.filter((l) => !l.settled);
  if (!open.length) return [];
  const t = loanTotals(open);
  const money = (o) => ['USD', 'KHR'].filter((c) => o[c]).map((c) => fmt(o[c], c)).join(' + ');
  const lines = ['🤝 Loans'];
  if (money(t.owedToMe)) lines.push(`💰 Owed to you: ${money(t.owedToMe)}`);
  if (money(t.iOwe)) lines.push(`💸 You owe: ${money(t.iOwe)}`);
  const due = all ? open : open.filter((l) => l.dueDate && l.dueDate <= today);
  for (const l of due) {
    const who = l.dir === 'lent' ? `${l.person} owes you` : `You owe ${l.person}`;
    const when = !l.dueDate ? '' : l.overdueDays ? ` (${l.overdueDays} ${l.overdueDays === 1 ? 'day' : 'days'} late)` : l.dueDate === today ? ' (due today)' : ` (due ${l.dueDate})`;
    lines.push(`${l.overdueDays ? '⏰' : l.dueDate === today ? '📌' : '•'} ${who} ${fmt(l.left, l.cur)}${when}`);
  }
  return lines;
}

const words = (s) => String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3);

/** Records incoming money as a payback on a loan: up to what is left, the rest of the entry stays normal money in. */
export async function recordPayback(repo, loan, entry, today, note = 'Matched from a bank alert') {
  const amount = roundAmount(Math.min(entry.amount, loan.left), loan.cur);
  await repo.insertLoanPayment(loan.id, { id: uuid(), date: entry.date, amount, note, entryId: entry.id });
  await repo.updateEntry(entry.id, { cat: 'Loan' });
  return { ...withStatus(await repo.getLoan(loan.id), today), paidNow: amount };
}

/** Open loans you lent, in the currency of an incoming entry: who could this money be from? */
export async function openLentLoans(repo, cur, today) {
  return (await repo.listLoans()).map((l) => withStatus(l, today)).filter((l) => l.dir === 'lent' && !l.settled && l.cur === cur);
}

/**
 * When money comes in from a bank alert, marks it as a payback if it clearly belongs to one open loan you lent:
 * the payer's name matches the borrower (any amount; an overpayment only counts up to what is left),
 * or the amount is exactly what one loan still owes. Returns the loan (with paidNow) or null.
 * Never double counts an entry already linked to a loan.
 */
export async function matchLoanPayback(repo, entry, today) {
  if (!entry || entry.type !== 'in' || await repo.loanForEntry(entry.id)) return null;
  const open = await openLentLoans(repo, entry.cur, today);
  if (!open.length) return null;
  const who = new Set(words(`${entry.counterparty || ''} ${entry.note || ''}`));
  const byName = open.filter((l) => words(l.person).some((w) => who.has(w)));
  const exact = open.filter((l) => Math.abs(l.left - entry.amount) < EPS[l.cur]);
  const hit = byName.length === 1 ? byName[0] : (!byName.length && exact.length === 1 ? exact[0] : null);
  return hit ? recordPayback(repo, hit, entry, today) : null;
}
