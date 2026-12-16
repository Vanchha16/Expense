export const pad = (n) => String(n).padStart(2, '0');
export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parseYmd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
export const shiftMonth = (ym, n) => { const [y, m] = ym.split('-').map(Number); const d = new Date(y, m - 1 + n, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
export const monthName = (ym) => parseYmd(ym + '-01').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
export const dayName = (s, today) => {
  if (s === today) return 'Today';
  const y = new Date(parseYmd(today)); y.setDate(y.getDate() - 1);
  if (s === ymd(y)) return 'Yesterday';
  return parseYmd(s).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
};
export const longDate = (s) => parseYmd(s).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });

export const fmt = (n, cur) => cur === 'KHR'
  ? `${Math.round(n).toLocaleString('en-US')} ៛`
  : n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
export const signed = (n, cur) => (n > 0 ? '+' : n < 0 ? '−' : '') + fmt(Math.abs(n), cur);
export const CURS = ['USD', 'KHR'];

export function sums(list) {
  const s = { USD: { in: 0, out: 0, n: 0 }, KHR: { in: 0, out: 0, n: 0 } };
  for (const e of list) { if (e.cat === 'Own transfer') continue; s[e.cur][e.type] += e.amount; s[e.cur].n++; } // own-account moves are not income or spending
  return s;
}
export const usedCurs = (s, fallback) => { const c = CURS.filter((k) => s[k].n); return c.length ? c : [fallback]; };

export function groupByDay(list) {
  const by = new Map();
  for (const e of list) { if (!by.has(e.date)) by.set(e.date, []); by.get(e.date).push(e); }
  return [...by.entries()].sort((a, b) => b[0].localeCompare(a[0]));
}

export function toCsv(list) {
  const q = (v) => { v = String(v ?? ''); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
  const rows = [...list].sort((a, b) => a.date.localeCompare(b.date) || (a.time || '').localeCompare(b.time || ''));
  return 'Date,Time,Type,Amount,Currency,Category,Note,Source,Bank,Ref\n'
    + rows.map((e) => [e.date, e.time, e.type === 'in' ? 'In' : 'Out', e.amount, e.cur, e.cat, e.note, e.source, e.bank, e.ref].map(q).join(',')).join('\n') + '\n';
}

export function describeRepeat(r) {
  const n = r.every;
  const unit = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' }[r.freq];
  let s = n === 1 ? `Every ${unit}` : `Every ${n} ${unit}s`;
  const start = parseYmd(r.startDate);
  if (r.freq === 'weekly') s += ` on ${start.toLocaleDateString('en-GB', { weekday: 'long' })}`;
  if (r.freq === 'monthly') s += ` on day ${r.anchorDay}`;
  if (r.freq === 'yearly') s += ` on ${start.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}`;
  return s;
}
