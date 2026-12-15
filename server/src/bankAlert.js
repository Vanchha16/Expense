// Reads ABA / ACLEDA style transaction alerts (Telegram notifications, forwarded SMS, pasted text).
//
// Bank alert wording changes over time and differs between apps, so this parser does not depend on one
// exact template. It looks for: one amount with a currency, words that say whether money came in or
// went out, a date/time, the other party, and a transaction id. If any of the first two are missing or
// ambiguous, the alert goes to the review queue instead of being logged.

import { addDays } from './time.js';

const KHMER_DIGITS = '០១២៣៤៥៦៧៨៩';
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const MON = '(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\\.?';

export function normalize(text) {
  return String(text ?? '')
    .replace(/[០-៩]/g, (c) => String(KHMER_DIGITS.indexOf(c)))
    .replace(/[   ]/g, ' ')
    .replace(/[​-‍﻿]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

export function detectBank(t) {
  if (/\bABA\b|ABA\s?Bank|PayWay/i.test(t)) return 'ABA';
  if (/ACLEDA|\bToanchet\b/i.test(t)) return 'ACLEDA';
  if (/\bWing\b/i.test(t)) return 'Wing';
  if (/Canadia/i.test(t)) return 'Canadia';
  return null;
}

const CUR_BEFORE = '(USD|US\\$|\\$|KHR|៛|Riels?)';
const CUR_AFTER = '(USD|KHR|៛|Riels?|\\$|ដុល្លារ|រៀល)';
const NUM = '(\\d{1,3}(?:,\\d{3})+(?:\\.\\d{1,2})?|\\d+(?:\\.\\d{1,2})?)';

function curCode(s) {
  const c = s.toUpperCase();
  if (c === 'USD' || c === 'US$' || c === '$' || s === 'ដុល្លារ') return 'USD';
  return 'KHR';
}

// Remove amounts that are not the transaction amount: balances, fees, limits.
function stripNoise(t) {
  const amt = `(?:${CUR_BEFORE}\\s?)?${NUM}(?:\\s?${CUR_AFTER})?`;
  return t
    .replace(new RegExp(`(?:available\\s+|avail\\.?\\s*|ledger\\s+|new\\s+|current\\s+)?(?:bal(?:ance)?\\.?|សមតុល្យ)\\s*(?:is|:|=|-)?\\s*${amt}`, 'gi'), ' ')
    .replace(new RegExp(`(?:fee|charges?|commission|limit|កម្រៃ)\\s*(?:is|:|=|-|of)?\\s*${amt}`, 'gi'), ' ');
}

function findAmounts(t) {
  const found = [];
  const re1 = new RegExp(`${CUR_BEFORE}\\s?${NUM}`, 'gi');
  const re2 = new RegExp(`(?<![\\w.,])${NUM}\\s?${CUR_AFTER}(?![a-z])`, 'gi');
  for (const m of t.matchAll(re1)) found.push({ cur: curCode(m[1]), amount: Number(m[2].replace(/,/g, '')), at: m.index });
  for (const m of t.matchAll(re2)) found.push({ cur: curCode(m[2]), amount: Number(m[1].replace(/,/g, '')), at: m.index });
  found.sort((a, b) => a.at - b.at);
  const uniq = [];
  for (const f of found) {
    if (!(f.amount > 0 && f.amount < 1e9)) continue;
    if (!uniq.some((u) => u.cur === f.cur && u.amount === f.amount)) uniq.push(f);
  }
  return uniq;
}

const IN_WORDS = [
  /\breceived\b/i, /\bcredited\b/i, /\bcredit(?:ed)? to your\b/i, /\bdeposit(?:ed)?\b/i, /\bpaid by\b/i,
  /\btransfer(?:red)? from\b/i, /\bfrom\b.{0,40}\bto your (?:account|a\/c)\b/i, /\bincoming\b/i, /\bcash[- ]in\b/i,
  /\brefund(?:ed)?\b/i, /\byou got\b/i, /\bCR\b/, /ទទួល/, /បានបញ្ចូល/,
];
const OUT_WORDS = [
  /\bdebited\b/i, /\bpaid to\b/i, /\byou(?: have)? paid\b/i, /\bpayment to\b/i, /\bpaid for\b/i, /\btransfer(?:red)? to\b/i,
  /\bsent to\b/i, /\byou(?: have)? sent\b/i, /\bwithdraw(?:al|n)?\b/i, /\bpurchase[ds]?\b/i, /\bspent\b/i, /\bcash[- ]out\b/i,
  /\bbill payment\b/i, /\btop[- ]?up\b/i, /\bDR\b/, /ផ្ទេរទៅ/, /ទូទាត់/, /ដកប្រាក់/, /បានបង់/,
];

function detectType(t) {
  const inHit = IN_WORDS.some((r) => r.test(t));
  const outHit = OUT_WORDS.some((r) => r.test(t));
  if (inHit && !outHit) return 'in';
  if (outHit && !inHit) return 'out';
  // Both: an explicit "your account was debited/credited" wins over looser words.
  const d = /\b(?:debited|withdrawn)\b/i.test(t), c = /\b(?:credited|deposited)\b/i.test(t);
  if (d && !c) return 'out';
  if (c && !d) return 'in';
  if (/\byou(?: have)? (?:paid|sent)\b/i.test(t) && !/\byou(?: have)? received\b/i.test(t)) return 'out';
  if (/\byou(?: have)? received\b/i.test(t) && !/\byou(?: have)? (?:paid|sent)\b/i.test(t)) return 'in';
  return null;
}

const pad = (n) => String(n).padStart(2, '0');
function validDate(y, m, d) {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

function findDate(t, today) {
  let m;
  if ((m = t.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/))) return validDate(+m[1], +m[2], +m[3]);
  // Cambodian banks write day first: 13/12/2026 or 13-12-26.
  if ((m = t.match(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\b/))) return validDate(+m[3], +m[2], +m[1]);
  if ((m = t.match(new RegExp(`\\b(\\d{1,2})[\\s-]?${MON}[\\s,-]*(\\d{2,4})?\\b`, 'i')))) {
    return withYear(m[3] ? +m[3] : null, MONTHS[m[2].toLowerCase()], +m[1], today);
  }
  if ((m = t.match(new RegExp(`\\b${MON}\\s(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s(\\d{4}))?\\b`, 'i')))) {
    return withYear(m[3] ? +m[3] : null, MONTHS[m[1].toLowerCase()], +m[2], today);
  }
  return null;
}

// "Dec 13" has no year: use this year, or last year if that would be more than a day in the future.
function withYear(y, mo, d, today) {
  if (y) return validDate(y, mo, d);
  const ty = Number(today.slice(0, 4));
  const guess = validDate(ty, mo, d);
  if (guess && guess > addDays(today, 1)) return validDate(ty - 1, mo, d);
  return guess;
}

function findTime(t) {
  const m = t.match(/\b(\d{1,2}):(\d{2})(?::\d{2})?\s?([AaPp])\.?[Mm]?\.?(?![a-z])/) || t.match(/\b(\d{1,2}):(\d{2})(?::\d{2})?\b/);
  if (!m) return null;
  let h = +m[1];
  const min = +m[2];
  if (m[3]) {
    const pm = m[3].toLowerCase() === 'p';
    if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12;
  }
  if (h > 23 || min > 59) return null;
  return `${pad(h)}:${pad(min)}`;
}

const STOP = '(?=\\s*(?:\\(|\\.(?:\\s|$)|,|;|\\n| on \\d| on [A-Z][a-z]{2}| at \\d| via | with | by | from | to | at | ref| trx| txn| tran|$))';
function findCounterparty(t, type) {
  const name = `([A-Za-z0-9][A-Za-z0-9&'._*\\- ]{1,59}?)`;
  const tries = type === 'in'
    ? [`paid by ${name}`, `received .{0,40}? from ${name}`, `from ${name}`]
    : [`(?:paid|payment|sent|transfer(?:red)?) (?:to|for) ${name}`, ` at ${name}`, ` to ${name}`];
  for (const p of tries) {
    const m = t.match(new RegExp(p + STOP, 'i'));
    if (m) {
      const v = m[1].trim().replace(/\s+/g, ' ');
      if (!/^(your|the|you|account|a\/c|acc)\b/i.test(v) && !/^[\d*x\s-]+$/i.test(v)) return v;
    }
  }
  // ABA merchant alerts: "... at SHOP NAME by Cashier" names the shop that received the money.
  if (type === 'in') {
    const m = t.match(new RegExp(` at ${name}${STOP}`, 'i'));
    if (m) return m[1].trim();
  }
  return null;
}

function findRef(t) {
  // An id must contain a digit, so words like "Transaction" are never taken as one.
  const ID = '((?=[A-Z0-9-]*\\d)[A-Z0-9][A-Z0-9-]{3,})';
  const m = t.match(new RegExp(`\\b(?:Trx|Txn)\\.?\\s*(?:ID|No|Ref)?\\.?\\s*[:#]?\\s*${ID}`, 'i'))
    || t.match(new RegExp(`\\bTransaction\\s+(?:ID|No|Ref(?:erence)?)\\.?\\s*[:#]?\\s*${ID}`, 'i'))
    || t.match(new RegExp(`\\b(?:Ref(?:erence)?(?:\\s*No)?|Hash)\\.?\\s*[:#]?\\s*${ID}`, 'i'));
  return m ? m[1] : null;
}

/**
 * @param {string} raw  the alert text
 * @param {{ today: string, messageDate?: string, messageTime?: string, sourceBank?: string }} ctx
 */
export function parseBankAlert(raw, ctx) {
  const text = normalize(raw);
  const reasons = [];
  const bank = ctx.sourceBank ?? detectBank(text);
  const cleaned = stripNoise(text);
  const amounts = findAmounts(cleaned);
  const type = detectType(cleaned);

  let amount = null, cur = null;
  if (amounts.length === 0) reasons.push('No amount with a currency found');
  else {
    ({ amount, cur } = amounts[0]);
    if (amounts.length > 1) reasons.push(`More than one amount found (${amounts.map((a) => `${a.amount} ${a.cur}`).join(', ')})`);
  }
  if (!type) reasons.push('Could not tell if money came in or went out');
  if (!bank && !/\b(account|a\/c|acc|trx|transaction|ref|khqr|bank)\b/i.test(text)) reasons.push('Does not look like a bank alert');

  const date = findDate(text, ctx.today) || ctx.messageDate || ctx.today;
  const time = findTime(text) || ctx.messageTime || null;
  const ref = findRef(text);
  const counterparty = type ? findCounterparty(text, type) : null;
  if (cur === 'KHR' && amount != null) amount = Math.round(amount);

  return {
    ok: reasons.length === 0,
    reasons,
    bank, amount, cur, type, date, time, counterparty, ref,
    dedupeKey: dedupeKey(text, bank, ref),
  };
}

export function dedupeKey(text, bank, ref, notificationAt) {
  if (ref) return `alert:${(bank || 'bank').toLowerCase()}:${ref.toUpperCase()}`;
  const fingerprint = hash(normalize(text).toLowerCase());
  if (notificationAt) return `alert:notification:${(bank || 'bank').toLowerCase()}:${notificationAt}:${fingerprint}`;
  return `alert:h:${fingerprint}`;
}

// 64-bit text fingerprint (two 32-bit FNV-1a style lanes) for spotting the same alert sent twice.
// Pure JavaScript so the same code runs on the server and in the browser preview.
function hash(s) {
  let h1 = 0x811c9dc5, h2 = 0x01000193 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) ^ (h2 >>> 15);
  }
  return ((h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0'));
}
