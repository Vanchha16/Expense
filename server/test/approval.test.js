import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { connect } from '../src/db.js';
import { createRepo } from '../src/repo.js';
import { createApp } from '../src/app.js';
import { approveAlerts, listAlertReview } from '../src/alerts.js';

const token = 'review-test-access';
const row = (number, note = `Test ${number}`) => ({
  type: number % 2 ? 'out' : 'in', cents: 150, cur: 'USD', date: '2026-12-14', time: '17:00',
  note, dedupeKey: `statement:wing:test-${number}`,
});

test('bulk API approves selected rows, then all pages, and leaves ambiguous alerts pending', async (t) => {
  const db = connect(':memory:');
  const repo = createRepo(db);
  const app = createApp({ repo, config: { appToken: token, tz: 'Asia/Phnom_Penh', telegram: { mode: 'off' } } });
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); db.close(); });
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/alerts`;
  const call = async (route, payload, authenticated = true) => {
    const response = await fetch(base + route, {
      method: payload ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', ...(authenticated ? { authorization: `Bearer ${token}` } : {}) },
      body: payload ? JSON.stringify(payload) : undefined,
    });
    return { status: response.status, body: await response.json() };
  };

  const unclear = await repo.createAlert({ rawText: 'Two possible amounts', status: 'pending', channel: 'paste',
    parsed: { ok: false, amount: 10, cur: 'USD', date: '2026-12-14', type: 'out' } });
  await repo.queueWingStatement(Array.from({ length: 91 }, (_, i) => row(i)));
  assert.equal((await call('/review', null, false)).status, 401);
  assert.equal((await call('/approve', { all: true }, false)).status, 401);

  const first = (await call('/review')).body;
  const next = (await call('/review?page=2')).body;
  assert.equal(first.readyCount, 91);
  assert.equal(first.alerts.length, 50);
  assert.equal(next.alerts.length, 42);
  assert.equal(next.snapshot, first.snapshot);
  assert.equal([...first.alerts, ...next.alerts].find(({ id }) => id === unclear.id).canApprove, false);
  assert.equal((await call('/approve', { ids: [unclear.id], snapshot: first.snapshot })).status, 400);
  const selected = [first.alerts.find((a) => a.canApprove).id, next.alerts.find((a) => a.canApprove).id];
  assert.deepEqual(await call('/approve', { ids: selected, snapshot: first.snapshot }), {
    status: 200, body: { approved: 2, duplicates: 0 },
  });
  assert.equal((await call('/approve', { all: true, snapshot: first.snapshot })).status, 409);
  assert.equal((await repo.listEntries({})).length, 2);
  const fresh = (await call('/review')).body;
  assert.equal(fresh.readyCount, 89);
  assert.deepEqual(await call('/approve', { all: true, snapshot: fresh.snapshot }), {
    status: 200, body: { approved: 89, duplicates: 0 },
  });
  assert.equal((await repo.listEntries({})).length, 91);
  assert.equal(await repo.countPendingAlerts(), 1);
});

test('a database failure rolls back the whole bulk approval', async (t) => {
  const db = connect(':memory:');
  t.after(() => db.close());
  const repo = createRepo(db);
  const rows = [row(1), row(2, 'Force failure')];
  await repo.queueWingStatement(rows);
  const review = await listAlertReview(repo, 1);
  db.exec(`CREATE TRIGGER fail_selected_entry BEFORE INSERT ON entries WHEN NEW.note = 'Force failure'
    BEGIN SELECT RAISE(ABORT, 'Test failure'); END`);
  const ids = rows.map(({ dedupeKey }) => review.alerts.find(({ parsed }) => parsed.dedupeKey === dedupeKey).id);
  await assert.rejects(approveAlerts(repo, { ids, snapshot: review.snapshot }), /Test failure/);
  assert.equal((await repo.listEntries({})).length, 0);
  assert.equal(await repo.countPendingAlerts(), 2);
});
