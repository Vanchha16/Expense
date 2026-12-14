// The Telegram menu: one message with buttons under it. Tapping a button rewrites that same message,
// so the chat does not fill up with replies.

import { fmt, signed, sums } from './format.js';
import { addDays, monthRange } from './time.js';
import { listLoans, loanLines } from './loans.js';

const CURS = ['USD', 'KHR'];
const MAX_BACK = 36; // months reachable with "Earlier month"

const ymLabel = (ym) => new Date(ym + '-01T00:00:00Z').toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayLabel = (ymd) => new Date(ymd + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const monthsBack = (ym, n) => {
  const [y, m] = ym.split('-').map(Number);
  const i = y * 12 + (m - 1) - n;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
};
const weekStart = (ymd) => addDays(ymd, -((new Date(ymd + 'T00:00:00Z').getUTCDay() + 6) % 7)); // Monday

/** Normalise callback data into a known view ("home", "today", "week", "month:N", "review", "loans"). */
export function parseView(data) {
  const v = String(data || '').replace(/^v:/, '');
  const month = v.match(/^month:(\d{1,2})$/);
  if (month) return `month:${Math.min(Number(month[1]), MAX_BACK)}`;
  return ['home', 'today', 'week', 'review', 'loans'].includes(v) ? v : 'home';
}

function keyboard(view) {
  const btn = (text, v) => ({ text, callback_data: `v:${v}` });
  const back = view.startsWith('month:') ? Number(view.slice(6)) : -1;
  const nav = [btn('‹ Earlier month', `month:${Math.min(back + 1, MAX_BACK)}`)];
  if (back > 0) nav.push(btn('Later month ›', `month:${back - 1}`));
  return {
    inline_keyboard: [
      [btn('Today', 'today'), btn('This week', 'week'), btn('This month', 'month:0')],
      nav,
      [btn('⏳ Review', 'review'), btn('🤝 Loans', 'loans')],
      [view === 'home' ? btn('🔄 Refresh', 'home') : btn('Back to summary', 'home')],
    ],
  };
}

function moneyLines(list, rate) {
  const s = sums(list);
  const used = CURS.filter((c) => s[c].in || s[c].out);
  if (!used.length) return ['Nothing recorded.'];
  const join = (fn) => used.map(fn).join(' · ');
  const lines = [
    `🟢 In: ${join((c) => fmt(s[c].in, c))}`,
    `🔴 Out: ${join((c) => fmt(s[c].out, c))}`,
    `${used.every((c) => s[c].in >= s[c].out) ? '📈' : '📉'} Net: ${join((c) => signed(s[c].in - s[c].out, c))}`,
  ];
  if (rate && used.length > 1) lines.push(`💱 All in USD: ${signed(s.USD.in - s.USD.out + (s.KHR.in - s.KHR.out) / rate, 'USD')}`);
  const outs = list.filter((e) => e.type === 'out').length;
  lines.push(`🧾 Payments: ${list.length} (${list.length - outs} in · ${outs} out)`);
  const cats = {};
  for (const e of list.filter((x) => x.type === 'out')) cats[`${e.cat}|${e.cur}`] = (cats[`${e.cat}|${e.cur}`] || 0) + e.amount;
  const usd = ([k, v]) => (k.endsWith('KHR') ? v / (rate || 4000) : v);
  const top = Object.entries(cats).sort((a, b) => usd(b) - usd(a)).slice(0, 3);
  if (top.length) lines.push(`🏷 Top: ${top.map(([k, v]) => `${k.split('|')[0]} ${fmt(v, k.split('|')[1])}`).join(', ')}`);
  return lines;
}

/** Text and buttons for one view. `now` is { date, time } in the app's time zone. */
export async function renderView(repo, view, now) {
  view = parseView(view);
  const today = now.date, ym = today.slice(0, 7);
  const upTo = `⏱ Up to ${dayLabel(today)} ${now.time}`;
  const { rate } = await repo.getSettings();
  let lines;

  if (view === 'home') {
    const [month, pending, loans] = await Promise.all([
      repo.listEntries({ from: `${ym}-01`, to: today }), repo.countPendingAlerts(), listLoans(repo, today),
    ]);
    const day = month.filter((e) => e.date === today);
    const d = sums(day);
    const open = loans.filter((l) => !l.settled).length;
    const dayUsed = CURS.filter((c) => d[c].in || d[c].out);
    lines = [
      `💰 Expense · ${ymLabel(ym)}`, upTo, '',
      `📅 Today: ${dayUsed.length ? dayUsed.map((c) => signed(d[c].in - d[c].out, c)).join(' · ') : 'nothing yet'}`,
      '', '📆 This month', ...moneyLines(month, rate), '',
      `⏳ Review: ${pending ? `${pending} waiting` : 'nothing waiting'}`,
      `🤝 Loans: ${open ? `${open} open` : 'none open'}`,
    ];
  } else if (view === 'today' || view === 'week') {
    const from = view === 'today' ? today : weekStart(today);
    const list = await repo.listEntries({ from, to: today });
    const title = view === 'today' ? `📅 Today · ${dayLabel(today)}` : `🗓 This week · ${dayLabel(from)} – ${dayLabel(today)}`;
    lines = [title, upTo, '', ...moneyLines(list, rate)];
  } else if (view.startsWith('month:')) {
    const back = Number(view.slice(6));
    const target = monthsBack(ym, back);
    const range = back === 0 ? { from: `${ym}-01`, to: today } : monthRange(target);
    const list = await repo.listEntries(range);
    lines = [`📆 ${ymLabel(target)}`, back === 0 ? upTo : `🗓 ${dayLabel(range.from)} – ${dayLabel(range.to)}`, '', ...moneyLines(list, rate)];
  } else if (view === 'review') {
    const n = await repo.countPendingAlerts();
    lines = ['⏳ Review', upTo, '', n ? `${n} bank ${n === 1 ? 'alert is' : 'alerts are'} waiting. Open the app to finish ${n === 1 ? 'it' : 'them'}.` : '✅ Nothing waiting for review.'];
  } else {
    const l = loanLines(await listLoans(repo, today), today, { all: true });
    lines = ['🤝 Loans', upTo, '', ...(l.length ? l.slice(1) : ['✅ No open loans. Nobody owes anybody.'])];
  }
  return { text: lines.join('\n'), reply_markup: keyboard(view) };
}
