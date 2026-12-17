import test from 'node:test';
import assert from 'node:assert/strict';
import { renderPaybackCard, niceDate } from '../src/paybackCard.js';
import { decodeQrFromImage } from '../src/qrImage.js';
import { crc16 } from '../src/khqr.js';

const base = '00020101021130420014wing_khqr@wing01091000000010207WINGPAY5204599953031165802KH5912VANCHHA LOUM6010Phnom Penh6304';
const qrText = base + crc16(base);

test('niceDate writes dates people can read', () => {
  assert.equal(niceDate('2026-12-05'), '5 Dec 2026');
  assert.equal(niceDate(''), '');
  assert.equal(niceDate(null), '');
});

test('payback card is a PNG that still scans, for new, part-paid, late and riel loans', async () => {
  const cases = [
    { person: 'Ah Hong', cur: 'USD', amount: 15, left: 15, date: '2026-12-10', dueDate: '2026-12-20', payments: [] },
    { person: 'Ah Hong', cur: 'USD', amount: 15, left: 4, date: '2026-12-10', dueDate: '2026-12-16', payments: [{ date: '2026-12-17', amount: 5 }, { date: '2026-12-18', amount: 3 }, { date: '2026-12-19', amount: 2 }, { date: '2026-12-20', amount: 1 }] },
    { person: 'សុខ Sok', cur: 'KHR', amount: 120000, left: 120000, date: '2026-12-10', dueDate: null, payments: [] },
  ];
  for (const loan of cases) {
    const png = await renderPaybackCard({ loan, qrText, payTo: 'CARD TEST', today: '2026-12-17' });
    assert.deepEqual([...png.slice(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
    assert.equal(await decodeQrFromImage(png), qrText);
  }
});
