// Loans typed in Telegram:
//   lent Sok 20            I lent Sok $20          borrowed Dara 50      I borrowed $50 from Dara
//   Sok returned 10        Sok paid me back $10    repaid Dara 20        I paid back Dara 20
// Leave the amount off a pay-back to clear what is left ("Sok returned").

const CUR = String.raw`(\$|usd\b|៛|khr\b|riel\b)`;
const AMT = String.raw`(?:${CUR}\s*)?(\d[\d,]*(?:\.\d+)?)\s*${CUR}?`;
const NAME = String.raw`([^\d$៛+\-\n]{1,40}?)`;

const RULES = [
  { kind: 'lend', re: new RegExp(String.raw`^(?:i\s+)?(?:lent|lend|loaned)\s+(?:to\s+)?${NAME}\s+${AMT}$`, 'i'), order: 'name-amt' },
  { kind: 'lend', re: new RegExp(String.raw`^(?:i\s+)?(?:lent|lend|loaned)\s+${AMT}\s+to\s+${NAME}$`, 'i'), order: 'amt-name' },
  { kind: 'borrow', re: new RegExp(String.raw`^(?:i\s+)?(?:borrowed|borrow)\s+(?:from\s+)?${NAME}\s+${AMT}$`, 'i'), order: 'name-amt' },
  { kind: 'borrow', re: new RegExp(String.raw`^(?:i\s+)?(?:borrowed|borrow)\s+${AMT}\s+from\s+${NAME}$`, 'i'), order: 'amt-name' },
  { kind: 'iPaid', re: new RegExp(String.raw`^(?:i\s+)?(?:repaid|repay|paid back|pay back|returned to|return to)\s+(?:to\s+)?${NAME}(?:\s+${AMT})?$`, 'i'), order: 'name-amt' },
  { kind: 'theyPaid', re: new RegExp(String.raw`^${NAME}\s+(?:repaid|returned|paid me back|pay me back|paid back|pay back|returned me)(?:\s+${AMT})?$`, 'i'), order: 'name-amt' },
  // Everyday wording that could also be a normal payment ("paid Grab 3"): only a loan when that person has an open one.
  { kind: 'iPaid', weak: true, re: new RegExp(String.raw`^(?:i\s+)?(?:paid|pay|returned|return)\s+(?:to\s+)?${NAME}(?:\s+${AMT})?$`, 'i'), order: 'name-amt' },
  { kind: 'theyPaid', weak: true, re: new RegExp(String.raw`^${NAME}\s+(?:paid|pays)(?:\s+me)?(?:\s+${AMT})?$`, 'i'), order: 'name-amt' },
];

function amountOf(pre, num, post) {
  if (num == null) return { amount: null, cur: null };
  const amount = Number(num.replace(/,/g, ''));
  if (!(amount > 0) || amount >= 1e9) return null;
  const sym = (pre || post || '').toLowerCase();
  // Same rule as quick add: no symbol, whole numbers of 1,000 and up are riel.
  const cur = sym ? (['$', 'usd'].includes(sym) ? 'USD' : 'KHR') : (Number.isInteger(amount) && amount >= 1000 ? 'KHR' : 'USD');
  return { amount, cur };
}

/** { kind: 'lend'|'borrow'|'iPaid'|'theyPaid', person, amount, cur } or null when the text is something else. */
export function parseLoanText(text) {
  const t = String(text || '').trim().replace(/\s+/g, ' ');
  if (!t || t.length > 80) return null;
  for (const { kind, re, order, weak } of RULES) {
    const m = t.match(re);
    if (!m) continue;
    const name = (order === 'amt-name' ? m[4] : m[1]).trim();
    const [pre, num, post] = order === 'amt-name' ? [m[1], m[2], m[3]] : [m[2], m[3], m[4]];
    const money = amountOf(pre, num, post);
    if (!name || !money) return null;
    if (!money.amount && (kind === 'lend' || kind === 'borrow')) return null;
    return { kind, person: name, ...money, ...(weak ? { weak: true } : {}) };
  }
  return null;
}

/** "12.5", "$12", "30000៛": an amount on its own, for replies to a loan prompt. */
export function parseAmountOnly(text) {
  const m = String(text || '').trim().match(new RegExp(String.raw`^${AMT}$`, 'i'));
  return m ? amountOf(m[1], m[2], m[3]) : null;
}

/** "Sok 20": a name and an amount, for replies to the "who?" prompt. */
export function parseNameAmount(text) {
  const m = String(text || '').trim().replace(/\s+/g, ' ').match(new RegExp(String.raw`^${NAME}\s+${AMT}$`, 'i'));
  const money = m && amountOf(m[2], m[3], m[4]);
  return money?.amount ? { person: m[1].trim(), ...money } : null;
}
