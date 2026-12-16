import { test } from 'node:test';
import assert from 'node:assert/strict';
import { replyFor } from '../src/telegram.js';
import { catLabel } from '../src/format.js';

test('logged notice puts each detail on its own line with an emoji', () => {
  const text = replyFor({ status: 'logged', entry: { type: 'out', amount: 12500, cur: 'KHR', cat: 'Transfer', counterparty: 'NIN RANITEY', bank: 'Wing', date: '2026-12-16', time: '18:44' } });
  assert.equal(text, '🔴 Logged money out: −12,500 ៛\n🔁 Transfer\n👤 NIN RANITEY\n🏦 Wing\n🕒 2026-12-16 18:44');
  const plain = replyFor({ status: 'logged', entry: { type: 'in', amount: 4, cur: 'USD', cat: 'Salary', date: '2026-12-16' } });
  assert.equal(plain, '🟢 Logged money in: +$4.00\n💼 Salary\n🕒 2026-12-16');
});

test('every category has an emoji; unknown ones get a tag', () => {
  assert.equal(catLabel('Food'), '🍜 Food');
  assert.equal(catLabel('Something new'), '🏷 Something new');
});
