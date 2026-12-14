// Plain data rules shared by the server and the in-browser preview (no Node-only imports).
import { isYmd, isHm } from './time.js';

export class ValidationError extends Error {}

const str = (v, max) => String(v ?? '').trim().slice(0, max);

export function roundAmount(amount, cur) {
  return cur === 'KHR' ? Math.round(amount) : Math.round(amount * 100) / 100;
}

// Validates and normalizes an entry coming from the API or an automation.
export function cleanEntry(input, { partial = false } = {}) {
  const e = {};
  const has = (k) => input[k] !== undefined;
  if (!partial || has('type')) {
    if (!['in', 'out'].includes(input.type)) throw new ValidationError('type must be "in" or "out"');
    e.type = input.type;
  }
  if (!partial || has('cur')) {
    if (!['USD', 'KHR'].includes(input.cur)) throw new ValidationError('cur must be "USD" or "KHR"');
    e.cur = input.cur;
  }
  if (!partial || has('amount')) {
    const a = Number(typeof input.amount === 'string' ? input.amount.replace(/[,\s$៛]/g, '') : input.amount);
    if (!Number.isFinite(a) || a <= 0 || a >= 1e12) throw new ValidationError('amount must be a number above 0');
    e.amount = a;
  }
  if (!partial || has('date')) {
    if (!isYmd(input.date)) throw new ValidationError('date must be YYYY-MM-DD');
    e.date = input.date;
  }
  if (has('time')) {
    if (input.time !== null && input.time !== '' && !isHm(input.time)) throw new ValidationError('time must be HH:MM');
    e.time = input.time || null;
  }
  if (!partial || has('cat')) e.cat = str(input.cat, 40) || 'Other';
  if (!partial || has('note')) e.note = str(input.note, 140);
  return e;
}

