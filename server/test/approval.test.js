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

async function alertApi(t) {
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
  return { call, repo, db };
}

test('bulk API approves selected rows, then all pages, and leaves ambiguous alerts pending', async (t) => {
  const { call, repo } = await alertApi(t);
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

test('alert bank filters scope counts, pages, logged results, and bulk approval', async (t) => {
  const { call, repo, db } = await alertApi(t);
  await repo.queueWingStatement(Array.from({ length: 52 }, (_, i) => row(i)));
  const addBank = (bank) => repo.createAlert({ rawText: `${bank} transfer`, status: 'pending', channel: 'paste', parsed: {
    bank, ok: true, amount: 3, cur: 'USD', date: '2026-12-14', type: 'out', dedupeKey: `test-bank:${bank}`,
  } });
  const aba = await addBank(' ABA Bank ');
  await addBank('ACLEDA');

  const first = (await call('/review?bank=wing')).body;
  const second = (await call('/review?bank=wing&page=2')).body;
  assert.deepEqual([first.bank, first.pendingCount, first.readyCount, first.pages], ['wing', 52, 52, 2]);
  assert.deepEqual([first.alerts.length, second.alerts.length], [50, 2]);
  assert.equal(first.snapshot, second.snapshot);
  assert.ok([...first.alerts, ...second.alerts].every((a) => a.parsed.bank === 'Wing'));
  assert.equal((await call('/review?bank=acleda')).body.readyCount, 1);
  assert.equal((await call('/review?bank=other')).status, 400);
  assert.equal((await call('?status=logged&bank=other')).status, 400);

  assert.equal((await call('/approve', { all: true, bank: 'aba', snapshot: first.snapshot })).status, 409);
  assert.equal((await call('/approve', { ids: [aba.id], bank: 'wing', snapshot: first.snapshot })).status, 400);
  assert.equal((await call('/approve', { all: true, bank: 'other', snapshot: first.snapshot })).status, 400);
  assert.deepEqual(await call('/approve', { ids: [second.alerts[0].id], bank: 'wing', snapshot: first.snapshot }), {
    status: 200, body: { approved: 1, duplicates: 0 },
  });
  const rest = (await call('/review?bank=wing')).body;
  assert.deepEqual(await call('/approve', { all: true, bank: 'wing', snapshot: rest.snapshot }), {
    status: 200, body: { approved: 51, duplicates: 0 },
  });
  assert.equal(await repo.countPendingAlerts(), 2);
  const abaReview = (await call('/review?bank=aba')).body;
  assert.deepEqual(abaReview.alerts.map((a) => a.id), [aba.id]);
  assert.equal((await call('/approve', { all: true, bank: 'aba', snapshot: abaReview.snapshot })).body.approved, 1);

  db.prepare('UPDATE alerts SET received_at = ? WHERE id = ?').run('2099-01-01T00:00:00.000Z', aba.id);
  assert.equal((await call('?status=logged&limit=1')).body[0].id, aba.id);
  assert.equal((await call('?status=logged&bank=wing&limit=1')).body[0].entry.bank, 'Wing');
  assert.equal((await call('?status=logged&bank=aba&limit=1')).body[0].id, aba.id);
  assert.deepEqual((await call('?status=logged&bank=acleda')).body, []);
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
