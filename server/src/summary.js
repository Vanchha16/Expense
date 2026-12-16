import { fmt, signed, sums, prettyDate, isOwnTransfer, catLabel } from './format.js';
import { listLoans, loanLines } from './loans.js';
import { addDays } from './time.js';

// A report sent in the small hours (before 06:00, e.g. at 00:00) covers the day that just ended;
// later times cover the same day.
export const reportDay = (summaryTime, today) => (summaryTime < '06:00' ? addDays(today, -1) : today);

const CURS = ['USD', 'KHR'];

// Plain-text daily report, short enough to read in a Telegram notification.
export async function buildDailySummary(repo, date, { today = date } = {}) {
  const [entries, settings, pending] = await Promise.all([
    repo.listEntries({ from: date.slice(0, 7) + '-01', to: date }),
    repo.getSettings(),
    repo.countPendingAlerts(),
  ]);
  const day = entries.filter((e) => e.date === date && !isOwnTransfer(e));
  const s = sums(day);
  const word = date === today ? 'today' : date === addDays(today, -1) ? 'yesterday' : 'on';
  const lines = [`📊 Money ${word} · ${prettyDate(date)}`];

  if (!day.length) {
    lines.push('', `😴 Nothing recorded ${word === 'on' ? 'that day' : word}.`);
  } else {
    const used = CURS.filter((c) => s[c].in || s[c].out);
    const join = (fn) => used.map(fn).join(' · ');
    const up = used.every((c) => s[c].in >= s[c].out);
    lines.push('', `🟢 In: ${join((c) => fmt(s[c].in, c))}`, `🔴 Out: ${join((c) => fmt(s[c].out, c))}`, `${up ? '📈' : '📉'} Net: ${join((c) => signed(s[c].in - s[c].out, c))}`);
    const r = settings.rate;
    if (r && used.length > 1) {
      lines.push(`💱 All in USD: ${signed(s.USD.in - s.USD.out + (s.KHR.in - s.KHR.out) / r, 'USD')} (at ${r.toLocaleString('en-US')} ៛ = $1)`);
    }
    const cats = {};
    for (const e of day.filter((x) => x.type === 'out')) {
      const k = `${e.cat}|${e.cur}`;
      cats[k] = (cats[k] || 0) + e.amount;
    }
    const top = Object.entries(cats).sort((a, b) => (b[1] / (b[0].endsWith('KHR') ? r || 4000 : 1)) - (a[1] / (a[0].endsWith('KHR') ? r || 4000 : 1))).slice(0, 3);
    if (top.length) lines.push('', '🏷 Top spending', ...top.map(([k, v]) => { const [cat, cur] = k.split('|'); return `   ${catLabel(cat)} ${fmt(v, cur)}`; }));
    const bank = day.filter((e) => e.source === 'bank').length, rep = day.filter((e) => e.source === 'repeat').length;
    const extra = [bank && `🏦 ${bank} from bank alerts`, rep && `🔁 ${rep} repeat`].filter(Boolean).join(', ');
    lines.push('', `🧾 ${day.length} ${day.length === 1 ? 'payment' : 'payments'}${extra ? ` (${extra})` : ''}`);
  }

  const m = sums(entries);
  const mUsed = CURS.filter((c) => m[c].in || m[c].out);
  if (mUsed.length) {
    const mj = (fn) => mUsed.map(fn).join(' · ');
    lines.push('', '📆 Month so far', `   🟢 In: ${mj((c) => fmt(m[c].in, c))}`, `   🔴 Out: ${mj((c) => fmt(m[c].out, c))}`);
  }
  const loans = repo.listLoans ? loanLines(await listLoans(repo, today), today) : [];
  if (loans.length) lines.push('', ...loans);
  if (pending) lines.push('', `⏳ ${pending} bank ${pending === 1 ? 'alert needs' : 'alerts need'} review in the app.`);
  return lines.join('\n');
}
