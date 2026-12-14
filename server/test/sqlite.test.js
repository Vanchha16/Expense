import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect } from '../src/db.js';
import { createRepo } from '../src/repo.js';

test('data in the SQLite file survives a restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-'));
  const file = path.join(dir, 'nested', 'money.db'); // folder is created if missing
  try {
    let db = connect(file);
    const e = await createRepo(db).createEntry({ type: 'out', amount: 2.5, cur: 'USD', cat: 'Coffee', date: '2026-12-13' }, { dedupeKey: 'k1' });
    await createRepo(db).updateSettings({ rate: 4100 });
    db.close();
    db = connect(file);
    const repo = createRepo(db);
    assert.equal((await repo.getEntry(e.id)).amount, 2.5);
    assert.equal((await repo.getSettings()).rate, 4100);
    assert.equal(await repo.createEntry({ type: 'out', amount: 1, cur: 'USD', date: '2026-12-13' }, { dedupeKey: 'k1' }), null);
    assert.match(e.createdAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    db.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
