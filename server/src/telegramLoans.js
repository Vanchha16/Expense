// Loan screens for the Telegram menu. Everything is a button; the only typing is a new name or an
// amount that is not on a button. Callback data: l:new:D · l:who:D:ID · l:amt:D:ID:N · l:pay:ID · l:full:ID · l:half:ID
// where D is L (I lent) or B (I borrowed) and ID is a loan id.
import { fmt } from './format.js';
import { listLoans } from './loans.js';

export const AMOUNTS = [[5, 'USD'], [10, 'USD'], [20, 'USD'], [50, 'USD'], [10000, 'KHR'], [20000, 'KHR'], [40000, 'KHR'], [100000, 'KHR']];
const btn = (text, data) => ({ text, callback_data: data });
const backRow = [btn('‹ Loans', 'v:loans')];
export const DIR = { L: 'lent', B: 'borrowed' };

/** Rows added to the Loans view: new-loan buttons and one button per open loan. */
export async function loanRows(repo, today) {
  const open = (await listLoans(repo, today)).filter((l) => !l.settled).slice(0, 6);
  return [
    [btn('➕ I lent', 'l:new:L'), btn('➕ I borrowed', 'l:new:B')],
    ...open.map((l) => [btn(`${l.person} · ${fmt(l.left, l.cur)} ${l.dir === 'lent' ? 'owes you' : 'you owe'}`.slice(0, 60), `l:pay:${l.id}`)]),
  ];
}

/** Text and buttons for a loan screen, or null when the data is not one. */
export async function renderLoanScreen(repo, data, today, ask = null) {
  const [, kind, a, b] = String(data).split(':');
  if (kind === 'new' && DIR[a]) {
    const all = await repo.listLoans();
    const seen = new Map();
    for (const l of all) if (!seen.has(l.person.toLowerCase())) seen.set(l.person.toLowerCase(), l);
    const names = [...seen.values()].slice(0, 8);
    const rows = [];
    for (let i = 0; i < names.length; i += 2) rows.push(names.slice(i, i + 2).map((l) => btn(l.person.slice(0, 24), `l:who:${a}:${l.id}`)));
    return {
      text: `🤝 ${a === 'L' ? 'I lent' : 'I borrowed'} · who?\n\n${names.length ? 'Tap a name, or reply' : 'Reply'} with a name and an amount, like Sok 20.\n\nref new:${a}`,
      reply_markup: { inline_keyboard: [...rows, backRow] },
    };
  }
  if (kind === 'who' && DIR[a]) {
    const person = b === '-' ? ask?.name : (await repo.getLoan(b))?.person;
    if (!person) return { text: 'That name is no longer there. Reply with a name and an amount, like Sok 20.', reply_markup: { inline_keyboard: [backRow] } };
    const rows = [];
    for (let i = 0; i < AMOUNTS.length; i += 4) rows.push(AMOUNTS.slice(i, i + 4).map(([amt, cur], j) => btn(fmt(amt, cur), `l:amt:${a}:${b}:${i + j}`)));
    return {
      text: `🤝 ${a === 'L' ? `I lent ${person}` : `I borrowed from ${person}`} · how much?\n\nTap an amount, or reply with one like 12.5 or 30000.\n\nref new:${a}:${b}`,
      reply_markup: { inline_keyboard: [...rows, [btn('‹ Names', `l:new:${a}`)]] },
    };
  }
  if (kind === 'pay') {
    const loan = (await listLoans(repo, today)).find((l) => l.id === a);
    if (!loan || loan.settled) return { text: '✅ That loan is already paid back.', reply_markup: { inline_keyboard: [backRow] } };
    const who = loan.dir === 'lent' ? `${loan.person} owes you` : `You owe ${loan.person}`;
    return {
      text: `🤝 ${who} ${fmt(loan.left, loan.cur)}${loan.left < loan.amount ? ` (of ${fmt(loan.amount, loan.cur)})` : ''}\n\nPaid back? Tap a button, or reply with an amount.\n\nref pay:${loan.id}`,
      reply_markup: { inline_keyboard: [[btn(`✅ Paid in full · ${fmt(loan.left, loan.cur)}`, `l:full:${loan.id}`)], [btn('½ Half', `l:half:${loan.id}`)], backRow] },
    };
  }
  return null;
}
