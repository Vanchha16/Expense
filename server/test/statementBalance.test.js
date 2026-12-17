import test from 'node:test';
import assert from 'node:assert/strict';
import { describeTx, itemsToLines, parseStatement, parseTransactions } from '../../web/src/statement.js';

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

test('reads who each debit was paid to', () => {
  const row = (y, desc, debit, credit, bal) => [
    item('15-Dec-2026', 28, y), item('09:40:08 PM', 29, y - 10), item('996', 118, y - 5), item('000245426349L61C', 154, y - 5),
    ...desc.map(([t, dy]) => item(t, 250, y + dy)),
    item(debit, 393, y - 5), item(credit, 473, y - 5), item(bal, 537, y - 5),
  ];
  const items = [
    ...row(230, [['KHQR to 120071714563143', 0], ['Gogi Korean BBQ Tuek Laak', -10]], '-31.24', '-', '36.38'),
    ...row(170, [['Direct Bank Transfer from', 11], ['005486946 SOKKHUON KHUN', 0], ['ABA Bank dd4b6165', -11]], '-', '10.41', '46.79'),
  ];
  const tx = parseTransactions([{ items, width: 595 }]);
  assert.equal(tx.length, 2);
  assert.deepEqual([tx[0].who, tx[0].debit, tx[0].credit], ['Gogi Korean BBQ Tuek Laak', 31.24, null]);
  assert.deepEqual([tx[1].kind, tx[1].debit, tx[1].credit], ['Bank transfer received', null, 10.41]);
});

test('describeTx handles own-account and unknown descriptions', () => {
  assert.equal(describeTx('Send Money Own Account').kind, 'Own account transfer');
  assert.equal(describeTx('NEW DEPOSIT').who, 'NEW DEPOSIT');
});
