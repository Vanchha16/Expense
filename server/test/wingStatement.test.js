import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acceptAlert } from '../src/alerts.js';
import { connect } from '../src/db.js';
import { createRepo } from '../src/repo.js';
import { readWingStatement } from '../src/wingStatement.js';

const text = (str, x, y) => ({ str, transform: [1, 0, 0, 1, x, y] });
const page = (items) => ({ getViewport: () => ({ width: 595 }), getTextContent: async () => ({ items }) });

function fixture(creditTotal = '25.00') {
  const firstItems = [
    text('Wing Bank', 40, 730),
    text('Account Number:', 40, 671), text('000100', 129, 671),
    text('Account Currency:', 40, 659), text('USD', 129, 659),
    text('Opening Balance:', 330, 675), text('100.00', 421, 675),
    text('Total Credit:', 330, 663), text(creditTotal, 421, 663),
    text('Total Debit:', 330, 651), text('-10.00', 421, 651),
    text('14-Dec-2026', 28, 530), text('10', 118, 525), text('Store', 244, 525),
    text('11:55:30 AM', 31, 520), text('-10.00', 391, 525), text('-', 473, 525), text('90.00', 535, 525),
  ];
  const secondItems = [
    text('14-Dec-2026', 28, 764), text('11', 118, 759), text('Refund', 244, 759),
    text('01:45:29 PM', 31, 754), text('-', 403, 759), text('25.00', 465, 759), text('115.00', 535, 759),
  ];
  const pages = [page(firstItems), page(secondItems)];
  const pdf = { numPages: pages.length, getPage: async (number) => pages[number - 1] };
  return readWingStatement(pdf, pages[0], firstItems);
}

test('Wing statement reads each movement across pages and reconciles both totals', async () => {
  const { rows } = await fixture();
  assert.deepEqual(rows.map(({ cents, cur, type, date, time, note }) => [cents, cur, type, date, time, note]), [
    [1000, 'USD', 'out', '2026-12-14', '11:55', 'Store'],
    [2500, 'USD', 'in', '2026-12-14', '13:45', 'Refund'],
  ]);
  assert.deepEqual(await fixture('24.99'), { rows: null });
});

test('Wing statement queues rows for review once, even after a row is accepted or dismissed', async () => {
  const { rows } = await fixture();
  const db = connect(':memory:');
  try {
    const repo = createRepo(db);
    assert.deepEqual(await repo.queueWingStatement(rows), { in: 1, out: 1 });
    assert.equal((await repo.listEntries({})).length, 0);
    assert.deepEqual(await repo.queueWingStatement(rows), { in: 0, out: 0 });
    const pending = await repo.listAlerts({ status: 'pending' });
    assert.equal(pending.length, 2);
    const accepted = pending.find((row) => row.parsed.type === 'out');
    await acceptAlert(repo, accepted.id, accepted.parsed);
    const dismissed = pending.find((row) => row.parsed.type === 'in');
    await repo.setAlertStatus(dismissed.id, 'dismissed');
    assert.deepEqual(await repo.queueWingStatement(rows), { in: 0, out: 0 });
    const newCredit = { ...rows[1], dedupeKey: `${rows[1].dedupeKey}:new` };
    assert.deepEqual(await repo.queueWingStatement([rows[0], newCredit]), { in: 1, out: 0 });
    assert.equal((await repo.listEntries({})).length, 1);
  } finally {
    db.close();
  }
});
