import test from 'node:test';
import assert from 'node:assert/strict';
import { buildKhqr, crc16, isBakongId, parseKhqr } from '../../web/src/khqr.js';

test('crc16 matches the CCITT-FALSE check value', () => assert.equal(crc16('123456789'), '29B1'));

test('builds a dynamic KHQR with a valid checksum', () => {
  const now = 1765900000000;
  const q = buildKhqr({ accountId: 'Vanchha@wing', name: 'Vanchha Loum', amount: 12.5, cur: 'USD', bill: 'LNab12cd340', now });
  assert.ok(q.startsWith('000201010212'));
  assert.ok(q.includes('29160012vanchha@wing'));
  assert.ok(q.includes('5303840') && q.includes('540512.50') && q.includes('5802KH'));
  assert.ok(q.includes('0013' + now) && q.includes('0113' + (now + 600000)));
  assert.equal(q.slice(-4), crc16(q.slice(0, -4)));
});

test('riel amounts have no decimals; bad input is rejected', () => {
  const q = buildKhqr({ accountId: 'a1@wing', name: 'A', amount: 40000.4, cur: 'KHR' });
  assert.ok(q.includes('5303116') && q.includes('540540000'));
  assert.throws(() => buildKhqr({ accountId: 'nope', name: 'A', amount: 1 }));
  assert.throws(() => buildKhqr({ accountId: 'a1@wing', name: 'A', amount: 0 }));
  assert.equal(isBakongId('name@wing'), true);
});

import { buildKhqr as serverBuild } from '../src/khqr.js';
test('the server copy of the KHQR builder matches the web one', () => {
  const o = { accountId: 'a1@wing', name: 'Test', amount: 3.5, cur: 'USD', bill: 'LN1', now: 1765900000000 };
  assert.equal(serverBuild(o), buildKhqr(o));
});

test('learns a Wing account block from a static QR and reuses it in a dynamic QR', () => {
  const wing = '00020101021130420014wing_khqr@wing01091009383650207WINGPAY5204599953031165802KH5912VANCHHA LOUM6010Phnom Penh62180307WINGP2P070300199170013176935534484563045198';
  const a = parseKhqr(wing);
  assert.deepEqual([a.id, a.cur, a.name, a.city], ['wing_khqr@wing', 'KHR', 'VANCHHA LOUM', 'Phnom Penh']);
  const dyn = buildKhqr({ acct: a.acct, name: a.name, city: a.city, amount: 40000, cur: 'KHR', bill: 'LN1' });
  assert.ok(dyn.includes('30420014wing_khqr@wing01091009383650207WINGPAY'));
  assert.ok(dyn.startsWith('000201010212') && dyn.includes('540540000'));
  assert.equal(dyn.slice(-4), crc16(dyn.slice(0, -4)));
  assert.throws(() => parseKhqr(wing.slice(0, -1) + '0')); // bad checksum
  assert.throws(() => parseKhqr('hello'));
});
