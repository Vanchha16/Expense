import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from '../src/app.js';
import { readBackup } from '../src/backup.js';
import { connect } from '../src/db.js';
import { cleanRecurring, runDueRecurring } from '../src/recurring.js';
import { createRepo } from '../src/repo.js';

const appToken = 'backup-test-access-code';
const date = '2026-12-07';
const payment = { date, type: 'in', amount: 12000, cur: 'KHR', cat: 'Salary' };

async function tracker(t) {
  const db = connect(':memory:');
  const repo = createRepo(db);
  const app = createApp({ repo, config: { appToken, tz: 'Asia/Phnom_Penh', telegram: { mode: 'off' } } });
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  t.after(() => new Promise((resolve) => server.close(() => { db.close(); resolve(); })));

  async function call(method, path, json, token = appToken) {
    const headers = { 'content-type': 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
      method, headers, body: json === undefined ? undefined : JSON.stringify(json),
    });
    return { status: response.status, headers: response.headers, body: await response.json() };
  }
  return { call, repo, db };
}

test('backup restores all tracker records, settings, links, and dedupe keys into another server', async (t) => {
  const source = await tracker(t);
  const target = await tracker(t);
  const bankText = 'You paid 5.25 USD to KOI THE TK from your account ***123 on 7 Dec 2026 at 08:05. Trx. ID: 99887766';
  const bank = (await source.call('POST', '/alerts', { text: bankText })).body;
  assert.equal(bank.status, 'logged');
  await source.call('POST', '/alerts', { text: 'An alert to check' });

  const rule = cleanRecurring({ ...payment, startDate: date, name: 'Weekly income', freq: 'weekly' }, null, date);
  await source.repo.saveRecurring(rule);
  const [repeated] = await runDueRecurring(source.repo, date);
  const loan = (await source.call('POST', '/loans', {
    person: 'Sample borrower', dir: 'lent', date, amount: 100, cur: 'USD', logMoney: true,
  })).body;
  const paid = (await source.call('POST', `/loans/${loan.id}/payments`, { date, amount: 25, logMoney: true })).body;
  await source.repo.updateSettings({ rate: 4100, defaultCur: 'KHR', summaryEnabled: false });
  await target.repo.updateSettings({ lastSummaryDate: date });
  const existing = await target.repo.createEntry(payment);

  assert.equal((await source.call('GET', '/backup', undefined, '')).status, 401);
  const { status, headers, body: backup } = await source.call('GET', '/backup');
  assert.equal(status, 200);
  assert.equal(headers.get('cache-control'), 'no-store');
  assert.equal(backup.version, 1);
  assert.equal('lastSummaryDate' in backup.settings, false);
  assert.equal((await target.call('POST', '/backup/restore', backup, '')).status, 401);

  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await target.call('POST', '/backup/restore', backup);
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { entries: 4, alerts: 2, recurring: 1, loans: 1, payments: 1 });
  }
  const { exportedAt, ...expected } = backup;
  const restored = (await target.call('GET', '/backup')).body;
  assert.ok(restored.exportedAt >= exportedAt);
  delete restored.exportedAt;
  assert.deepEqual(restored, expected);
  assert.equal((await target.repo.getSettings()).lastSummaryDate, date);
  assert.equal((await target.call('GET', `/entries/${existing.id}`)).status, 404);
  assert.equal((await target.call('GET', `/entries/${bank.entry.id}`)).body.alert.rawText, bankText);
  assert.equal((await target.call('GET', `/entries/${repeated.id}`)).body.repeat.id, rule.id);
  assert.equal((await target.call('GET', `/entries/${paid.payments[0].entryId}`)).body.loan.id, loan.id);
  assert.equal((await target.call('POST', '/alerts', { text: bankText })).body.status, 'duplicate');
  assert.deepEqual(await runDueRecurring(target.repo, date), []);
});

test('invalid backups and failed writes leave the destination data intact', async (t) => {
  const target = await tracker(t);
  const existing = await target.repo.createEntry(payment);
  const { body: backup } = await target.call('GET', '/backup');
  const entry = backup.entries[0];

  for (const invalid of [
    { ...backup, version: 99 },
    { ...backup, entries: [entry, entry] },
    { ...backup, entries: [{ ...entry, amount: 'bad amount' }] },
  ]) {
    assert.equal((await target.call('POST', '/backup/restore', invalid)).status, 400);
  }
  assert.deepEqual(await target.repo.listEntries(), [existing]);

  target.db.exec(`CREATE TRIGGER abort_restore BEFORE INSERT ON entries
    BEGIN SELECT RAISE(ABORT, 'test write failure'); END;`);
  await assert.rejects(target.repo.restoreBackup(readBackup(backup)), /test write failure/);
  assert.deepEqual(await target.repo.listEntries(), [existing]);
});

test('restore accepts backups above the ordinary JSON request limit', async (t) => {
  const target = await tracker(t);
  const { body: backup } = await target.call('GET', '/backup');
  backup.alerts = Array.from({ length: 30 }, () => ({
    id: crypto.randomUUID(), rawText: 'x'.repeat(4000), channel: 'paste', status: 'dismissed', reasons: [],
    receivedAt: backup.exportedAt,
  }));
  assert.ok(JSON.stringify(backup).length > 100 * 1024);
  const restored = await target.call('POST', '/backup/restore', backup);
  assert.equal(restored.status, 200);
  assert.equal(restored.body.alerts, 30);
});
