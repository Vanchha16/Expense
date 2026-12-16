export const fmt = (n, cur) => cur === 'KHR'
  ? `${Math.round(n).toLocaleString('en-US')} ៛`
  : n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

export const signed = (n, cur) => (n > 0 ? '+' : n < 0 ? '−' : '') + fmt(Math.abs(n), cur);

export const isOwnTransfer = (e) => e.cat === 'Own transfer';

export function sums(list) {
  const s = { USD: { in: 0, out: 0 }, KHR: { in: 0, out: 0 } };
  for (const e of list) if (!isOwnTransfer(e)) s[e.cur][e.type] += e.amount;
  return s;
}

export const prettyDate = (ymd) => new Date(ymd + 'T00:00:00Z')
  .toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
