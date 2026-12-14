// Quick add from Telegram: "2.5 coffee", "15000 lunch", "+300 salary", "$4 grab", "12000៛ market".

import { CATEGORIES, pickCategory } from './categorize.js';

// Everyday words that the bank-alert rules don't cover.
const WORDS = [
  ['out', 'Food', /\b(lunch|dinner|breakfast|meal|eat|rice|bai|soup|fruit|snack|groceries|grocery)\b/i],
  ['out', 'Coffee', /\b(drink|drinks|juice|milk ?tea|bubble)\b/i],
  ['out', 'Transport', /\b(moto|motodop|bus|bike|gas|car|wash)\b/i],
  ['out', 'Phone and internet', /\b(phone|data|wifi|card)\b/i],
  ['out', 'Bills', /\b(water|power|electric)\b/i],
  ['out', 'Shopping', /\b(clothes|shoes|lazada|amazon|taobao|gift)\b/i],
  ['in', 'Gift', /\b(gift|angpao|ang pao|lucky money)\b/i],
  ['in', 'Sales', /\b(sale|sold|sell|customer)\b/i],
];
const ALERT_WORDS = /\b(paid|received|transferred|trx|account|via|balance|amount)\b/i;
const PATTERN = /^([+-])?\s*(\$|usd\b|៛|khr\b|riel\b)?\s*(\d[\d,]*(?:\.\d+)?)\s*(\$|usd\b|៛|khr\b|riel\b)?\s*(.*)$/i;

/** { type, amount, cur, note } for a quick-add message, or null when the text is something else. */
export function parseQuickAdd(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 60 || t.includes('\n') || ALERT_WORDS.test(t)) return null;
  const m = t.match(PATTERN);
  if (!m) return null;
  const [, sign, pre, num, post, rest] = m;
  const amount = Number(num.replace(/,/g, ''));
  if (!(amount > 0) || amount >= 1e9) return null;
  const note = rest.trim();
  if (/\d/.test(note.replace(/\b\d{1,2}(st|nd|rd|th)?\b/g, '')) && note.length > 20) return null;
  const sym = (pre || post || '').toLowerCase();
  // No symbol: whole numbers of 1,000 and up are riel ("15000 lunch"); smaller ones are dollars.
  const cur = sym ? (['$', 'usd'].includes(sym) ? 'USD' : 'KHR') : (Number.isInteger(amount) && amount >= 1000 ? 'KHR' : 'USD');
  if (cur === 'USD' && amount >= 1e6) return null;
  return { type: sign === '+' ? 'in' : 'out', amount, cur, note };
}

/** The category a quick-add note points to: a category name, an everyday word, then the alert rules. */
export async function quickCategory({ type, note }) {
  const n = note.toLowerCase();
  if (!n) return 'Other';
  const named = CATEGORIES[type].find((c) => c.toLowerCase() === n || c.toLowerCase().split(' ')[0] === n.split(' ')[0]);
  if (named) return named;
  for (const [t, cat, re] of WORDS) if (t === type && re.test(note)) return cat;
  const cat = await pickCategory({ type, counterparty: null, text: note });
  return cat === 'Transfer' ? 'Other' : cat;
}
