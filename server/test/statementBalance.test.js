import test from 'node:test';
import assert from 'node:assert/strict';
import { itemsToLines, parseStatement } from '../../web/src/statement.js';

const item = (str, x, y) => ({ str, transform: [1, 0, 0, 1, x, y] });

test('reads the Wing statement summary', () => {
  const lines = itemsToLines([
    item('Account Number:', 10, 700), item('103533108', 120, 700),
    item('Account Currency:', 10, 690), item('USD', 120, 690),
    item('For period 15-Dec-2026 - 17-Dec-2026', 300, 720),
    item('Opening Balance:', 300, 700), item('0.20', 420, 700),
    item('Total Credit:', 300, 690), item('170.41', 420, 690),
    item('Total Debit:', 300, 680), item('-159.20', 420, 680),
    item('Ending Balance:', 300, 670), item('11.41', 420, 670),
    item('Available Balance', 300, 650), item('11.41', 420, 650),
    item('Wing Bank (Cambodia) Plc.', 10, 20),
  ]).join('\n');
  const r = parseStatement(lines);
  assert.deepEqual({ ...r }, {
    bank: 'Wing Bank', cur: 'USD', balance: 11.41, opening: 0.2, credit: 170.41, debit: -159.2,
    blocked: null, asOf: '17-Dec-2026', account: '••••3108',
  });
});

test('falls back to Ending Balance and handles overdrawn and thousands', () => {
  assert.equal(parseStatement('Wing Bank\nEnding Balance : 1,234.50').balance, 1234.5);
  assert.equal(parseStatement('Wing Bank\nEnding Balance : -12.00').balance, -12);
});

test('returns null when no balance is present', () => {
  assert.equal(parseStatement('hello world'), null);
});
