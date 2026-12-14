// The sample alerts below are written to resemble ABA / ACLEDA notifications. They are not copies of real
// messages: replace or add to them with real (redacted) alerts to tune the parser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBankAlert, dedupeKey } from '../src/bankAlert.js';

const ctx = { today: '2026-12-13', messageDate: '2026-12-13', messageTime: '20:00' };
const p = (t, c = ctx) => parseBankAlert(t, c);

test('ABA merchant (PayWay / KHQR) alert: money in', () => {
  const r = p('$12.50 paid by SOK DARA (*123) on Dec 13, 09:41 AM via ABA PAY at COFFEE TIME by Cashier. Trx. ID: 176543210987. APV: 123456.');
  assert.equal(r.ok, true, r.reasons.join());
  assert.deepEqual([r.type, r.amount, r.cur, r.date, r.time, r.bank, r.ref], ['in', 12.5, 'USD', '2026-12-13', '09:41', 'ABA', '176543210987']);
  assert.equal(r.counterparty, 'SOK DARA');
});

test('ABA merchant alert in riel', () => {
  const r = p('៛20,000 paid by CHAN THY (*567) on 12-Dec-2026 10:15PM via ABA KHQR (ACLEDA Bank Plc.) at MY SHOP. Trx. ID: 17000123');
  assert.equal(r.ok, true, r.reasons.join());
  assert.deepEqual([r.type, r.amount, r.cur, r.date, r.time], ['in', 20000, 'KHR', '2026-12-12', '22:15']);
});

test('ABA personal payment: money out, counterparty', () => {
  const r = p('You paid 5.25 USD to KOI THE TK from your account ***123 on 13 Dec 2026 at 08:05. Trx. ID: 99887766');
  assert.equal(r.ok, true, r.reasons.join());
  assert.deepEqual([r.type, r.amount, r.cur, r.time], ['out', 5.25, 'USD', '08:05']);
  assert.equal(r.counterparty, 'KOI THE TK');
});

test('ABA personal received transfer', () => {
  const r = p('You received 150.00 USD from VANNA LIM to your account ***123 on Dec 13, 2026 11:20 AM. Trx. ID: 55443322');
  assert.equal(r.ok, true, r.reasons.join());
  assert.deepEqual([r.type, r.amount, r.counterparty], ['in', 150, 'VANNA LIM']);
});

test('ACLEDA debit SMS ignores the balance', () => {
  const r = p('ACLEDA Bank: Your account 0001-xxxx-1234 has been debited USD 15.00 on 13/12/2026 14:22. Ref: FT2634712345. Balance: USD 1,230.55');
  assert.equal(r.ok, true, r.reasons.join());
  assert.deepEqual([r.type, r.amount, r.cur, r.date, r.time, r.bank, r.ref], ['out', 15, 'USD', '2026-12-13', '14:22', 'ACLEDA', 'FT2634712345']);
});

test('ACLEDA credit in KHR with available balance and fee', () => {
  const r = p('ACLEDA: Acc xxx1234 credited KHR 40,000.00 from CHAN THY on 11/12/26 08:05AM. Fee: KHR 0.00. Avail. Bal: KHR 1,250,000.00');
  assert.equal(r.ok, true, r.reasons.join());
  assert.deepEqual([r.type, r.amount, r.cur, r.date, r.time], ['in', 40000, 'KHR', '2026-12-11', '08:05']);
});

test('Khmer digits and words', () => {
  const r = p('ABA: អ្នកបានទទួល ១០.០០ USD ពី SOK DARA');
  assert.equal(r.type, 'in');
  assert.equal(r.amount, 10);
});

test('no date falls back to the message date and time', () => {
  const r = p('ABA: You paid USD 3.00 to SMART AXIATA. Trx. ID: 1234567', { today: '2026-12-13', messageDate: '2026-12-12', messageTime: '18:30' });
  assert.equal(r.date, '2026-12-12');
  assert.equal(r.time, '18:30');
});

test('Dec 31 seen on Jan 1 is last year', () => {
  const r = p('$1.00 paid by A B on Dec 31, 11:59 PM via ABA PAY. Trx. ID: 77777777', { today: '2027-01-01' });
  assert.equal(r.date, '2026-12-31');
});

test('ambiguous direction goes to review', () => {
  const r = p('ABA: Transaction of USD 10.00 on 13/12/2026. Trx. ID: 12345678');
  assert.equal(r.ok, false);
  assert.match(r.reasons.join(), /in or went out/);
  assert.equal(r.amount, 10);
});

test('two amounts go to review', () => {
  const r = p('ABA: You paid USD 10.00 and KHR 4,000 to ABC. Trx. ID: 12345678');
  assert.equal(r.ok, false);
});

test('no amount and not a bank alert', () => {
  const r = p('hello, see you at 5');
  assert.equal(r.ok, false);
  assert.equal(r.reasons.length, 3);
});

test('dedupe key uses the transaction id, else the text', () => {
  assert.equal(p('$1 paid by X on Dec 1 via ABA PAY. Trx. ID: abc12345').dedupeKey, 'alert:aba:ABC12345');
  assert.equal(dedupeKey('Same  text', null, null), dedupeKey('same text', null, null));
});

test('the word "Transaction" is not taken as a transaction id', () => {
  const r = p('ABA: Transaction of USD 10.00 on 13/12/2026 15:02. Trx. ID: 12345678');
  assert.equal(r.ref, '12345678');
  assert.equal(p('Transaction of USD 10.00 on 13/12/2026').ref, null);
  assert.equal(p('Transaction ID: FT99887 debited USD 1.00').ref, 'FT99887');
});
