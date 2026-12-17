// End-to-end tests against a fresh in-memory SQLite database. Telegram is faked: nothing leaves the machine.
import { crc16 } from '../src/khqr.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from '../src/db.js';
import { createRepo } from '../src/repo.js';
import { createApp } from '../src/app.js';
import { TelegramBot } from '../src/telegram.js';
import { createScheduler } from '../src/scheduler.js';
import { runDueRecurring, cleanRecurring, advance } from '../src/recurring.js';
import { localNow, addDays } from '../src/time.js';

const TZ = 'Asia/Phnom_Penh';
const TOKEN = 'test-access-code-123';
let db, repo, server, base, sent, calls = [], bot, nextId = 100, editError = null;

const fakeFiles = {};
const photos = [];
const fakeFetch = async (url, init = {}) => {
  const method = url.split('/').pop();
  if (url.includes('/file/bot')) {
    const bytes = fakeFiles[method];
    return { ok: !!bytes, status: bytes ? 200 : 404, arrayBuffer: async () => bytes.slice(0) };
  }
  if (init.body instanceof FormData) { photos.push({ method, chat: init.body.get('chat_id'), caption: init.body.get('caption'), file: init.body.get('photo'), markup: init.body.get('reply_markup') }); return { json: async () => ({ ok: true, result: { message_id: ++nextId } }) }; }
  const body = JSON.parse(init.body);
  if (method === 'getFile') return { json: async () => ({ ok: true, result: { file_path: body.file_id } }) };
  calls.push({ method, body, id: method === 'sendMessage' ? nextId + 1 : undefined });
  if (method === 'sendMessage') { sent.push(body); return { json: async () => ({ ok: true, result: { message_id: ++nextId } }) }; }
  if (method === 'editMessageText' && editError) return { json: async () => ({ ok: false, description: editError }) };
  return { json: async () => ({ ok: true, result: true }) };
};

// The newest screen the bot showed (a fresh message or an in-place edit), and its message id.
const shown = () => calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').at(-1);
const shownId = () => { const c = shown(); return c.method === 'sendMessage' ? c.id : c.body.message_id; };

const call = async (method, path, body, token = TOKEN) => {
  const res = await fetch(base + path, {
    method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};

before(async () => {
  db = connect(':memory:');
  repo = createRepo(db);
  sent = [];
  bot = new TelegramBot({ token: 'fake', chatIds: ['111'], tz: TZ, repo, fetchImpl: fakeFetch, log: { error() {}, info() {} } });
  const config = { tz: TZ, appToken: TOKEN, ingestToken: 'sms-token-456', corsOrigin: '', telegram: { mode: 'polling' } };
  const app = createApp({ repo, config, bot });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); db.close(); });

test('API needs the access code', async () => {
  assert.equal((await call('GET', '/api/entries', undefined, null)).status, 401);
  assert.equal((await call('GET', '/api/entries', undefined, 'wrong')).status, 401);
  assert.equal((await call('GET', '/api/entries')).status, 200);
});

test('add, edit, list and delete entries', async () => {
  const bad = await call('POST', '/api/entries', { type: 'out', amount: -1, cur: 'USD', date: '2026-12-13' });
  assert.equal(bad.status, 400);
  const a = await call('POST', '/api/entries', { type: 'out', amount: '1,234.567', cur: 'USD', cat: 'Rent', note: 'Dec', date: '2026-12-01' });
  assert.equal(a.status, 201);
  assert.equal(a.body.amount, 1234.57);
  const k = await call('POST', '/api/entries', { type: 'in', amount: 40000.4, cur: 'KHR', cat: '', date: '2026-12-02', time: '08:30' });
  assert.equal(k.body.amount, 40000);
  assert.equal(k.body.cat, 'Other');
  const ed = await call('PUT', `/api/entries/${a.body.id}`, { amount: 300, note: 'changed' });
  assert.deepEqual([ed.body.amount, ed.body.note, ed.body.cat], [300, 'changed', 'Rent']);
  const list = await call('GET', '/api/entries?month=2026-12');
  assert.equal(list.body.length, 2);
  assert.equal((await call('GET', '/api/entries?month=2026-11')).body.length, 0);
  assert.equal((await call('DELETE', `/api/entries/${a.body.id}`)).status, 204);
  assert.equal((await call('DELETE', `/api/entries/${a.body.id}`)).status, 404);
});

test('pasted alert is logged once, with a learned category', async () => {
  const text = 'You paid 5.25 USD to KOI THE TK from your account ***123 on 13 Dec 2026 at 08:05. Trx. ID: 99887766';
  const r = await call('POST', '/api/alerts', { text });
  assert.equal(r.body.status, 'logged');
  assert.deepEqual([r.body.entry.source, r.body.entry.cat, r.body.entry.amount, r.body.entry.time], ['bank', 'Coffee', 5.25, '08:05']);
  assert.equal((await call('POST', '/api/alerts', { text })).body.status, 'duplicate');
  // Change the category; the next alert from the same payee should follow it.
  const d = await call('GET', `/api/entries/${r.body.entry.id}`);
  assert.equal(d.body.alert.rawText, text);
  assert.equal(d.body.alert.channel, 'paste');
  assert.equal(d.body.entry.counterparty, 'KOI THE TK');
  await call('PUT', `/api/entries/${r.body.entry.id}`, { cat: 'Food' });
  const r2 = await call('POST', '/api/alerts', { text: text.replace('99887766', '99887767') });
  assert.equal(r2.body.entry.cat, 'Food');
});

test('unreadable alert waits for review, then is accepted', async () => {
  const r = await call('POST', '/api/alerts', { text: 'ABA: Transaction of USD 10.00 on 13/12/2026. Trx. ID: 12345678' });
  assert.equal(r.body.status, 'pending');
  const meta = await call('GET', '/api/meta');
  assert.equal(meta.body.pendingAlerts, 1);
  const pend = await call('GET', '/api/alerts?status=pending');
  assert.equal(pend.body[0].parsed.amount, 10);
  const acc = await call('POST', `/api/alerts/${r.body.alert.id}/accept`, { type: 'out', amount: 10, cur: 'USD', date: '2026-12-13', cat: 'Shopping', note: '' });
  assert.equal(acc.body.alert.status, 'logged');
  assert.equal(acc.body.entry.source, 'bank');
  assert.equal((await call('GET', '/api/meta')).body.pendingAlerts, 0);
  // The same alert sent again is recognised as already logged.
  assert.equal((await call('POST', '/api/alerts', { text: 'ABA: Transaction of USD 10.00 on 13/12/2026. Trx. ID: 12345678' })).body.status, 'duplicate');
});

test('dismiss an alert', async () => {
  const r = await call('POST', '/api/alerts', { text: 'hello there' });
  assert.equal(r.body.status, 'pending');
  assert.equal((await call('POST', `/api/alerts/${r.body.alert.id}/dismiss`)).body.status, 'dismissed');
});

test('SMS forwarder ingest uses its own token', async () => {
  const text = 'ACLEDA Bank: Your account 0001-xxxx-1234 has been debited USD 15.00 on 13/12/2026 14:22. Ref: FT2634712345. Balance: USD 1,230.55';
  const res = await fetch(`${base}/api/ingest?token=wrong`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
  assert.equal(res.status, 401);
  const ok = await fetch(`${base}/api/ingest`, { method: 'POST', headers: { 'content-type': 'text/plain', 'x-ingest-token': 'sms-token-456' }, body: text });
  assert.equal(ok.status, 201);
  assert.equal((await ok.json()).entry.bank, 'ACLEDA');
});

test('an SMS-forwarded payment sends a Telegram message; a duplicate or a paste does not', async () => {
  const text = 'ACLEDA Bank: Your account 0001-xxxx-1234 has been debited USD 7.00 on 13/12/2026 15:05. Ref: FT2634799999. Balance: USD 1,223.55';
  const post = (body) => fetch(`${base}/api/ingest`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ingest-token': 'sms-token-456' }, body: JSON.stringify(body) });
  sent.length = 0;
  assert.equal((await post({ text })).status, 201);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chat_id, '111');
  assert.match(sent[0].text, /Logged money out: .*7\.00/);
  assert.equal((await post({ text })).status, 200); // same alert again
  assert.equal(sent.length, 1);
  await post({ text: 'ACLEDA Bank: Your account 0001-xxxx-1234 has been debited USD 8.00 on 13/12/2026 15:06. Ref: FT2634700001. Balance: USD 1,215.55', channel: 'paste' });
  assert.equal(sent.length, 1);
});

async function postNotificationFixture(t, body, path = '/api/ingest') {
  const response = await call('POST', path, body);
  const { entry, alert } = response.body;
  if (alert) {
    t.after(async () => {
      if (entry) await repo.deleteEntry(entry.id);
      db.prepare('DELETE FROM alerts WHERE id = ?').run(alert.id);
    });
  }
  return response;
}

test('notification ingest uses the source bank for the payment and its reference', async (t) => {
  const text = 'Received from TEST PAYEE\nAmount: $2.50\nSender Bank: ABA\nRef: SOURCE314159';
  const before = sent.length;
  const explicit = await postNotificationFixture(t, { text, channel: 'paste', bank: 'Wing Bank' });
  assert.equal(explicit.status, 201);
  assert.deepEqual([explicit.body.entry.bank, explicit.body.entry.type, explicit.body.entry.amount], ['Wing', 'in', 2.5]);
  assert.equal(explicit.body.alert.channel, 'paste');
  assert.equal(explicit.body.alert.parsed.dedupeKey, 'alert:wing:SOURCE314159');
  assert.equal(sent.length, before);

  const repeat = await postNotificationFixture(t, { text: `Wing Bank\n${text}`, channel: 'paste' });
  assert.equal(repeat.status, 200);
  assert.equal(repeat.body.status, 'duplicate');

  const legacy = await postNotificationFixture(t, {
    text: 'ACLEDA\nReceived USD 3.00 from TEST via ABA. Ref: SOURCE271828', channel: 'paste',
  });
  assert.equal(legacy.status, 201);
  assert.equal(legacy.body.entry.bank, 'ACLEDA');

  const bankOnly = await postNotificationFixture(t, { text: 'Received USD 4.50', channel: 'paste', bank: 'ABA' });
  assert.equal(bankOnly.status, 201);
  assert.equal(bankOnly.body.entry.bank, 'ABA');

  const invalid = await postNotificationFixture(t, { text, channel: 'paste', bank: 'Unknown' });
  assert.equal(invalid.status, 400);
  assert.match(invalid.body.error, /Choose Wing, ABA, or ACLEDA/);
});

test('notification ingest recognises a replay of the exact alert saved under its old bank', async (t) => {
  const text = 'Wing Bank\nReceived USD 5.00 from TEST via ABA. Ref: SOURCE141421';
  const old = await postNotificationFixture(t, { text }, '/api/alerts');
  assert.equal(old.body.entry.bank, 'ABA');
  const replay = await postNotificationFixture(t, { text, channel: 'paste' });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.status, 'duplicate');

  const distinct = await postNotificationFixture(t, {
    text: 'Wing Bank\nTransferred to TEST via ABA\nAmount: $5.00\nRef: SOURCE141421', channel: 'paste',
  });
  assert.equal(distinct.status, 201);
  assert.deepEqual([distinct.body.entry.bank, distinct.body.entry.type], ['Wing', 'out']);
});

test('reference-free notification retries log once, and later identical notifications log separately', async (t) => {
  const event = { bank: 'Wing', channel: 'paste', text: 'Received from REPEAT TEST\nAmount: $6.25', notificationAt: '2026-12-13T09:01:02.123+07:00' };
  const sameInstant = { ...event, notificationAt: '2026-12-13T02:01:02.123Z' };
  const pair = await Promise.all([postNotificationFixture(t, event), postNotificationFixture(t, sameInstant)]);
  assert.deepEqual(pair.map((r) => r.body.status).sort(), ['duplicate', 'logged']);
  const first = pair.find((r) => r.body.status === 'logged').body.entry;
  assert.deepEqual([first.bank, first.date, first.time, first.ref], ['Wing', '2026-12-13', '09:01', null]);

  const later = await postNotificationFixture(t, { ...event, notificationAt: '2026-12-13T09:01:02.124+07:00' });
  assert.equal(later.status, 201);
  assert.notEqual(later.body.entry.id, first.id);
  const invalid = await postNotificationFixture(t, { ...event, notificationAt: '2026-12-13T09:01:02' });
  assert.equal(invalid.status, 400);
  assert.match(invalid.body.error, /notificationAt/);
  assert.equal((await postNotificationFixture(t, { ...event, notificationAt: '2026-02-30T09:01:02+07:00' })).status, 400);
});

test('simultaneous notification retries share one review item and a dismissed alert stays dismissed', async (t) => {
  const event = { bank: 'ACLEDA', channel: 'paste', text: 'Transaction amount: $6.50', notificationAt: '2026-12-13T09:01:09+07:00' };
  const pair = await Promise.all([postNotificationFixture(t, event), postNotificationFixture(t, event)]);
  assert.deepEqual(pair.map((r) => r.body.status).sort(), ['duplicate', 'pending']);
  const alert = pair.find((r) => r.body.status === 'pending').body.alert;
  assert.equal((await call('POST', `/api/alerts/${alert.id}/dismiss`)).status, 200);
  assert.equal((await postNotificationFixture(t, event)).body.status, 'duplicate');
});

test('the bank reference takes precedence over the notification date for duplicate detection', async (t) => {
  const event = { bank: 'ABA', channel: 'paste', text: 'You received USD 2.75. Ref: SHORTCUT624', notificationAt: '2026-12-13T09:01:00Z' };
  assert.equal((await postNotificationFixture(t, event)).status, 201);
  const replay = await postNotificationFixture(t, { ...event, notificationAt: '2026-12-13T09:02:00Z' });
  assert.equal(replay.body.status, 'duplicate');
});

test('auto-log off sends parsed alerts to review', async () => {
  await call('PUT', '/api/settings', { autoLogAlerts: false });
  const r = await call('POST', '/api/alerts', { text: '$3.00 paid by A B (*1) on Dec 13, 10:00 AM via ABA PAY. Trx. ID: 31313131' });
  assert.equal(r.body.status, 'pending');
  await call('PUT', '/api/settings', { autoLogAlerts: true });
  await call('POST', `/api/alerts/${r.body.alert.id}/dismiss`);
});

test('repeat schedule math', () => {
  assert.equal(advance('2026-01-31', 'monthly', 1, 31), '2026-02-28');
  assert.equal(advance('2026-02-28', 'monthly', 1, 31), '2026-03-31');
  assert.equal(advance('2028-02-29', 'yearly', 1, 29), '2029-02-28');
  assert.equal(advance('2026-12-13', 'weekly', 2, 13), '2026-12-27');
  const r = cleanRecurring({ name: 'Rent', type: 'out', amount: 300, cur: 'USD', freq: 'monthly', startDate: '2026-01-05' }, null, '2026-12-13');
  assert.equal(r.nextDate, '2027-01-05'); // past dates are not back-filled
});

test('repeat payments are added on schedule, once', async () => {
  const today = localNow(TZ).date;
  const c = await call('POST', '/api/recurring', { name: 'Phone top-up', type: 'out', amount: 5, cur: 'USD', cat: 'Phone and internet', freq: 'weekly', startDate: today });
  assert.equal(c.status, 201);
  assert.equal(c.body.nextDate, addDays(today, 7)); // today's one was added straight away
  let rows = (await repo.listEntries({ from: today, to: today })).filter((e) => e.source === 'repeat');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].note, 'Phone top-up');
  assert.equal((await call('GET', `/api/entries/${rows[0].id}`)).body.repeat.name, 'Phone top-up');
  // Server was off for three weeks: missed occurrences are filled in with their own dates.
  const later = addDays(today, 21);
  const added = await runDueRecurring(repo, later);
  assert.deepEqual(added.map((e) => e.date), [addDays(today, 7), addDays(today, 14), addDays(today, 21)]);
  assert.equal((await runDueRecurring(repo, later)).length, 0);
  // Pause it.
  const p = await call('PUT', `/api/recurring/${c.body.id}`, { active: false });
  assert.equal(p.body.active, false);
  assert.equal((await call('DELETE', `/api/recurring/${c.body.id}`)).status, 204);
  const end = await call('POST', '/api/recurring', { name: 'Gym', type: 'out', amount: 20, cur: 'USD', freq: 'monthly', startDate: addDays(today, 1), endDate: addDays(today, 2) });
  assert.equal(end.body.nextDate, addDays(today, 1));
  await runDueRecurring(repo, addDays(today, 40));
  assert.equal((await repo.getRecurring(end.body.id)).nextDate, null);
});

test('daily summary text and Telegram send', async () => {
  await repo.updateSettings({ summaryTime: '21:00' }); // an evening report covers the same day
  const today = localNow(TZ).date;
  await call('POST', '/api/entries', { type: 'in', amount: 100, cur: 'USD', cat: 'Salary', date: today });
  await call('POST', '/api/entries', { type: 'out', amount: 12000, cur: 'KHR', cat: 'Food', date: today });
  await call('PUT', '/api/settings', { rate: 4000 });
  const s = await call('GET', '/api/summary');
  assert.match(s.body.text, /🟢 In: \$100\.00/);
  assert.match(s.body.text, /Out: .*12,000 ៛/);
  assert.match(s.body.text, /🏷 Top spending\n   /);
  assert.match(s.body.text, /💱 All in USD: \+\$/);
  sent = [];
  const r = await call('POST', '/api/summary/send');
  assert.equal(r.status, 200);
  assert.equal(sent[0].chat_id, '111');
});

test('scheduler sends the summary once a day after its time', async () => {
  await repo.updateSettings({ summaryTime: '00:00', summaryEnabled: true, lastSummaryDate: '' });
  sent = [];
  const sch = createScheduler({ repo, bot, tz: TZ, log: { info() {}, error() {} } });
  await sch.tick();
  await sch.tick();
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /^📊 Money yesterday/);
});

test('Telegram: only the allowed chat is served; forwarded alerts are logged', async () => {
  sent = [];
  const msg = (chatId, text, extra = {}) => ({ update_id: 1, message: { chat: { id: chatId }, date: Math.floor(Date.now() / 1000), text, ...extra } });
  await bot.handleUpdate(msg(999, '$9.00 paid by X Y (*1) on Dec 13, 10:00 AM via ABA PAY. Trx. ID: 42424242'));
  assert.equal(sent.length, 0);
  await bot.handleUpdate(msg(111, '$9.00 paid by X Y (*1) on Dec 13, 10:00 AM via ABA PAY. Trx. ID: 42424242', { forward_origin: { date: 1765595000 } }));
  assert.match(sent[0].text, /^🟢 Logged money in: \+\$9\.00/);
  await bot.handleUpdate(msg(111, '/review'));
  assert.match(sent[1].text, /Review/);
  const open = new TelegramBot({ token: 'fake', chatIds: [], tz: TZ, repo, fetchImpl: fakeFetch });
  await open.handleUpdate(msg(555, '/start'));
  assert.match(sent[2].text, /TELEGRAM_CHAT_ID=555/);
});

test('Telegram menu: one message with buttons, a tap replaces the screen with a fresh message, a new menu deletes the old one', async () => {
  sent = []; calls = [];
  const msg = (chatId, text, id) => ({ update_id: 1, message: { message_id: id, chat: { id: chatId }, date: Math.floor(Date.now() / 1000), text } });
  const of = (m) => calls.filter((c) => c.method === m);

  await bot.handleUpdate(msg(111, '/start', 7));
  assert.equal(of('setMyCommands').length, 1);
  // The old reply keyboard is cleared, and that helper message deleted again.
  assert.deepEqual(sent[0].reply_markup, { remove_keyboard: true });
  const menu = sent[1];
  assert.match(menu.text, /^💰 Expense · /);
  assert.match(menu.text, /This month/);
  const labels = menu.reply_markup.inline_keyboard.flat().map((b) => b.text);
  assert.deepEqual(labels, ['📅 Today', '🗓 This week', '📆 This month', '‹ Earlier month', '⏳ Review', '🤝 Loans', '🔄 Refresh']);
  const menuId = nextId;
  const deleted = of('deleteMessage').map((c) => c.body.message_id);
  assert.ok(deleted.includes(7), 'the typed /start is removed');
  assert.ok(deleted.includes(menuId - 1), 'the keyboard-clearing message is removed');
  assert.deepEqual((await repo.getSettings()).telegramMenus, { 111: menuId });

  // Tapping a button sends the new screen as a fresh message and deletes the tapped one: only the newest screen stays.
  calls = []; sent = [];
  let cur = menuId;
  const tap = async (data, chatId = 111) => {
    await bot.handleUpdate({ update_id: 2, callback_query: { id: 'q1', data, message: { message_id: cur, chat: { id: chatId } } } });
    if (chatId === 111 && of('sendMessage').length) cur = nextId;
  };
  await tap('v:week');
  assert.equal(of('answerCallbackQuery').length, 1);
  assert.equal(of('editMessageText').length, 0);
  const week = of('sendMessage').at(-1).body;
  assert.match(week.text, /^🗓 This week/);
  assert.ok(week.reply_markup.inline_keyboard.flat().some((b) => b.text === '🏠 Back to summary'));
  assert.ok(of('deleteMessage').some((c) => c.body.message_id === menuId), 'the tapped menu is removed');
  assert.deepEqual((await repo.getSettings()).telegramMenus, { 111: nextId });
  await tap('v:month:1');
  const prev = of('sendMessage').at(-1).body;
  assert.match(prev.text, /^📆 \w+ \d{4}/);
  assert.deepEqual(prev.reply_markup.inline_keyboard[1].map((b) => b.callback_data), ['v:month:2', 'v:month:0']);
  await tap('v:today');
  assert.match(of('sendMessage').at(-1).body.text, /^📅 Today/);
  await tap('v:loans');
  assert.match(of('sendMessage').at(-1).body.text, /^🤝 Loans/);
  assert.equal(of('editMessageText').length, 0);

  // A stranger's tap does nothing.
  calls = [];
  await tap('v:home', 999);
  assert.equal(of('sendMessage').length + of('editMessageText').length, 0);

  // A typed command sends a fresh menu and deletes the previous menu message.
  calls = []; sent = [];
  await bot.handleUpdate(msg(111, '/today', 8));
  assert.match(sent[0].text, /^📅 Today/);
  assert.deepEqual(of('deleteMessage').map((c) => c.body.message_id).sort(), [8, cur].sort());
  assert.deepEqual((await repo.getSettings()).telegramMenus, { 111: nextId });

  // A tap on the old reply keyboard still works and removes that keyboard.
  sent = [];
  await bot.handleUpdate(msg(111, '📆 Month', 9));
  assert.deepEqual(sent[0].reply_markup, { remove_keyboard: true });
  assert.match(sent[1].text, /^📆 /);

  // Not the owner's chat: only the setup hint, no menu.
  sent = [];
  const open = new TelegramBot({ token: 'fake', chatIds: [], tz: TZ, repo, fetchImpl: fakeFetch });
  await open.handleUpdate(msg(555, '/start', 1));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].reply_markup, undefined);
});

test('Telegram: a receipt PDF shared from a bank app is read and logged once', async () => {
  const fs = await import('node:fs');
  fakeFiles['receipt.pdf'] = new Uint8Array(fs.readFileSync(new URL('./fixtures/receipt.pdf', import.meta.url))).buffer;
  sent = [];
  const pdf = (id) => ({ update_id: 3, message: { message_id: id, chat: { id: 111 }, date: Math.floor(Date.now() / 1000),
    document: { file_id: 'receipt.pdf', file_name: 'Transaction Detail-000234726348FLYK.pdf', mime_type: 'application/pdf', file_size: 900 } } });
  await bot.handleUpdate(pdf(20));
  assert.match(sent[0].text, /^🔴 Logged money out: −\$1\.00/);
  assert.match(sent[0].text, /LOUM VANCHHA/);
  assert.match(sent[0].text, /2026-12-14 16:35/);
  await bot.handleUpdate(pdf(21));
  assert.equal(sent[1].text, '♻️ Already logged this one.');
  // A missing file, a picture, and a stranger's PDF.
  await bot.handleUpdate({ update_id: 4, message: { message_id: 22, chat: { id: 111 }, date: 1, document: { file_id: 'gone.pdf', mime_type: 'application/pdf', file_size: 10 } } });
  assert.match(sent[2].text, /couldn't open that PDF/);
  await bot.handleUpdate({ update_id: 5, message: { message_id: 23, chat: { id: 111 }, date: 1, photo: [{ file_id: 'x' }] } });
  assert.match(sent[3].text, /can't read pictures/);
  await bot.handleUpdate({ update_id: 6, message: { message_id: 24, chat: { id: 999 }, date: 1, document: { file_id: 'receipt.pdf', mime_type: 'application/pdf', file_size: 900 } } });
  assert.equal(sent.length, 4);
});

test('Telegram quick add: "2.5 coffee" adds a payment, Undo removes it; alerts are not mistaken for it', async () => {
  const { parseQuickAdd } = await import('../src/quickAdd.js');
  assert.deepEqual(parseQuickAdd('2.5 coffee'), { type: 'out', amount: 2.5, cur: 'USD', note: 'coffee' });
  assert.deepEqual(parseQuickAdd('15000 lunch'), { type: 'out', amount: 15000, cur: 'KHR', note: 'lunch' });
  assert.deepEqual(parseQuickAdd('+300 salary'), { type: 'in', amount: 300, cur: 'USD', note: 'salary' });
  assert.deepEqual(parseQuickAdd('12,000៛ market'), { type: 'out', amount: 12000, cur: 'KHR', note: 'market' });
  assert.equal(parseQuickAdd('$9.00 paid by X Y (*1) on Dec 13, 10:00 AM via ABA PAY. Trx. ID: 4242'), null);
  assert.equal(parseQuickAdd('hello'), null);

  sent = []; calls = [];
  const today = localNow(TZ).date;
  const msg = (text, id) => ({ update_id: id, message: { message_id: id, chat: { id: 111 }, date: Math.floor(Date.now() / 1000), text } });
  await bot.handleUpdate(msg('15000 lunch', 30));
  assert.match(sent[0].text, /^✅ Added −15,000 ៛ · Food/);
  const undo = sent[0].reply_markup.inline_keyboard[0][0];
  assert.equal(undo.text, '↩️ Undo');
  const id = undo.callback_data.slice(2);
  const entry = await repo.getEntry(id);
  assert.deepEqual([entry.type, entry.amount, entry.cur, entry.cat, entry.note, entry.date, entry.source], ['out', 15000, 'KHR', 'Food', 'lunch', today, 'manual']);

  await bot.handleUpdate({ update_id: 8, callback_query: { id: 'q', data: undo.callback_data, message: { message_id: nextId, chat: { id: 111 } } } });
  assert.ok(!(await repo.getEntry(id)));
  assert.match(calls.filter((c) => c.method === 'editMessageText').at(-1).body.text, /^↩️ Removed −15,000 ៛ · Food/);

  await bot.handleUpdate(msg('+300 salary', 31));
  assert.match(sent[1].text, /^✅ Added \+\$300\.00 · Salary/);
});

test('Telegram Quick Add writes each message once, including after Undo', async () => {
  sent = [];
  const text = '2.5 retry test coffee';
  const chat = { id: 111 };
  const update = { update_id: 90, message: { message_id: 90, chat, text } };
  const quickEntries = async () => (await repo.listEntries()).filter((entry) => entry.note === 'retry test coffee');

  await Promise.all([bot.handleUpdate(update), bot.handleUpdate(update)]);
  assert.equal((await quickEntries()).length, 1);
  assert.equal(sent.length, 1);
  const undo = sent[0].reply_markup.inline_keyboard[0][0];
  await bot.handleUpdate({ callback_query: { id: 'quick-retry-undo', data: undo.callback_data, message: { message_id: nextId, chat } } });

  await bot.handleUpdate(update);
  assert.equal((await quickEntries()).length, 0);
  assert.equal(sent.length, 1);

  await bot.handleUpdate({ update_id: 91, message: { ...update.message, message_id: 91 } });
  assert.equal((await quickEntries()).length, 1);
  assert.equal(sent.length, 2);
});

test('Telegram menu: each chat keeps its own menu message (two chats do not delete each other\'s)', async () => {
  const two = new TelegramBot({ token: 'fake', chatIds: ['111', '222'], tz: TZ, repo, fetchImpl: fakeFetch, log: { error() {}, info() {} } });
  const msg = (chatId, text, id) => ({ update_id: 9, message: { message_id: id, chat: { id: chatId }, date: Math.floor(Date.now() / 1000), text } });
  const deleted = () => calls.filter((c) => c.method === 'deleteMessage').map((c) => `${c.body.chat_id}:${c.body.message_id}`);
  const before = (await repo.getSettings()).telegramMenus[111];

  calls = [];
  await two.handleUpdate(msg(222, '/menu', 500));
  const second = (await repo.getSettings()).telegramMenus;
  assert.ok(second[222], 'the second chat gets its own menu');
  assert.equal(second[111], before, 'the first chat\'s menu is untouched');
  assert.ok(!deleted().includes(`222:${before}`) && !deleted().includes(`111:${before}`), 'nobody\'s menu was deleted');

  calls = [];
  await two.handleUpdate(msg(111, '/menu', 501));
  const third = (await repo.getSettings()).telegramMenus;
  assert.ok(deleted().includes(`111:${before}`), 'chat 111 replaces its own old menu');
  assert.equal(third[222], second[222], 'chat 222 keeps its menu');
  assert.notEqual(third[111], before);

  // The old single-value format is still understood, and the app cannot overwrite the bot's records.
  await repo.updateSettings({ telegramMenus: { 333: 42, bad: 1, 444: -5 } });
  assert.deepEqual(Object.keys((await repo.getSettings()).telegramMenus).sort(), ['111', '222', '333']);
  assert.equal((await call('PUT', '/api/settings', { telegramMenus: { 111: 1 } })).status, 200);
  assert.equal((await repo.getSettings()).telegramMenus[111], third[111]);
});

test('loans: lend, partial and full payback, money logged, delete cleans up', async () => {
  const today = localNow(TZ).date;
  const past = addDays(today, -10), due = addDays(today, -3);
  assert.equal((await call('POST', '/api/loans', { person: '', dir: 'lent', amount: 5, cur: 'USD', date: past })).status, 400);
  assert.equal((await call('POST', '/api/loans', { person: 'Dara', dir: 'lent', amount: 5, cur: 'USD', date: past, dueDate: addDays(past, -1) })).status, 400);

  const c = await call('POST', '/api/loans', { person: ' Dara ', dir: 'lent', amount: '50', cur: 'USD', date: past, dueDate: due, note: 'Phone repair', logMoney: true });
  assert.equal(c.status, 201);
  const L = c.body;
  assert.deepEqual([L.person, L.left, L.paid, L.settled, L.overdueDays], ['Dara', 50, 0, false, 3]);
  const out = await call('GET', `/api/entries/${L.entryId}`);
  assert.deepEqual([out.body.entry.type, out.body.entry.amount, out.body.entry.cat, out.body.entry.note], ['out', 50, 'Loan', 'Lent to Dara']);
  assert.deepEqual(out.body.loan, { id: L.id, person: 'Dara', dir: 'lent' });

  assert.equal((await call('POST', `/api/loans/${L.id}/payments`, { amount: 60 })).status, 400); // more than is left
  const p1 = await call('POST', `/api/loans/${L.id}/payments`, { amount: 20, logMoney: true });
  assert.deepEqual([p1.body.paid, p1.body.left, p1.body.settled], [20, 30, false]);
  const back = await call('GET', `/api/entries/${p1.body.payments[0].entryId}`);
  assert.deepEqual([back.body.entry.type, back.body.entry.note, back.body.loan.id], ['in', 'Paid back by Dara', L.id]);

  assert.equal((await call('PUT', `/api/loans/${L.id}`, { amount: 10 })).status, 400); // below what is paid
  const ed = await call('PUT', `/api/loans/${L.id}`, { amount: 40 });
  assert.equal(ed.body.left, 20);
  assert.equal((await call('GET', `/api/entries/${L.entryId}`)).body.entry.amount, 40); // logged entry follows

  const s = await call('GET', `/api/summary?date=${today}`);
  assert.match(s.body.text, /Owed to you: \$20\.00/);
  assert.match(s.body.text, /Dara owes you \$20\.00 \(3 days late\)/);

  const b = await call('POST', '/api/loans', { person: 'Sokha', dir: 'borrowed', amount: 100000, cur: 'KHR', date: today });
  assert.equal(b.body.entryId, null); // not logged as money in
  const p2 = await call('POST', `/api/loans/${L.id}/payments`, { amount: 20 });
  assert.equal(p2.body.settled, true);
  assert.equal((await call('POST', `/api/loans/${L.id}/payments`, { amount: 1 })).status, 400);

  const list = (await call('GET', '/api/loans')).body;
  assert.deepEqual(list.map((l) => l.person), ['Sokha', 'Dara']); // open first
  sent = [];
  await bot.handleUpdate({ update_id: 2, message: { chat: { id: 111 }, date: 1, text: '/loans' } });
  assert.match(sent[0].text, /You owe: 100,000 ៛/);

  const p = (await call('DELETE', `/api/loans/${L.id}/payments/${p2.body.payments[1].id}`)).body;
  assert.equal(p.settled, false);
  assert.equal((await call('DELETE', `/api/loans/${L.id}`)).status, 204);
  assert.equal((await call('GET', `/api/entries/${L.entryId}`)).status, 404);
  assert.equal((await call('GET', `/api/entries/${p1.body.payments[0].entryId}`)).status, 404);
  assert.equal((await call('GET', `/api/loans/${L.id}`)).status, 404);
  await call('DELETE', `/api/loans/${b.body.id}`);
});

test('a midnight report covers the day that just ended, once', async () => {
  const { reportDay, buildDailySummary } = await import('../src/summary.js');
  assert.equal(reportDay('00:00', '2026-12-14'), '2026-12-13');
  assert.equal(reportDay('21:00', '2026-12-14'), '2026-12-14');
  const text = await buildDailySummary(repo, '2026-12-13', { today: '2026-12-14' });
  assert.match(text, /^📊 Money yesterday · Sun,? 13 Dec 2026/);

  await repo.updateSettings({ summaryTime: '00:00', summaryEnabled: true, lastSummaryDate: '' });
  sent = [];
  // 00:00:30 on 14 Dec in Phnom Penh (UTC+7) is 17:00:30 UTC on 13 Dec.
  let clock = new Date('2026-12-13T17:00:30Z');
  const sch = createScheduler({ repo, bot, tz: TZ, log: { info() {}, error() {} }, now: () => clock });
  await sch.tick();
  await sch.tick();
  clock = new Date('2026-12-14T02:00:00Z'); // 09:00 the same morning
  await sch.tick();
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /^📊 Money yesterday · Sun,? 13 Dec 2026/);
  assert.equal((await repo.getSettings()).lastSummaryDate, '2026-12-13');
  clock = new Date('2026-12-14T17:00:30Z'); // next midnight
  await sch.tick();
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /^📊 Money yesterday · Mon,? 14 Dec 2026/);
});

test('Telegram message for an unreadable alert says what is wrong', async () => {
  const { replyFor } = await import('../src/telegram.js');
  const text = replyFor({ status: 'pending', alert: { rawText: 'ACLEDA', parsed: { bank: 'ACLEDA' }, reasons: ['No amount with a currency found'] } });
  assert.match(text, /Needs a check: Amount not found · ACLEDA/);
  assert.match(text, /No amount with a currency found/);
  assert.match(text, /"ACLEDA"/);
});

test('unreadable alert notice carries a Review button', async () => {
  const { replyExtra } = await import('../src/telegram.js');
  assert.equal(replyExtra({ status: 'pending' }).reply_markup.inline_keyboard[0][0].callback_data, 'v:review');
  assert.deepEqual(replyExtra({ status: 'logged' }), {});
});

test('Telegram review: dismiss, log a ready alert, and finish an unreadable one by replying', async () => {
  // Start clean: nothing else may be waiting.
  for (const a of await repo.listAlerts({ status: 'pending', limit: 50 })) await repo.setAlertStatus(a.id, 'dismissed');
  const settings = await repo.getSettings();
  await repo.updateSettings({ autoLogAlerts: false });
  try {
    await call('POST', '/api/alerts', { text: 'ACLEDA' });
    const ready = await call('POST', '/api/alerts', { text: '$6.50 paid by Cafe Z (*1) on Dec 13, 10:00 AM via ABA PAY. Trx. ID: 77001122' });
    assert.equal(ready.body.status, 'pending');
    const unreadable = (await repo.listAlerts({ status: 'pending', limit: 50 })).find((a) => a.rawText === 'ACLEDA');
    calls = []; sent = [];
    const msgId = 900;
    const tap = (data) => bot.handleUpdate({ update_id: 3, callback_query: { id: 'r', data, message: { message_id: msgId, chat: { id: 111 } } } });
    const lastEdit = () => shown().body;

    await tap('v:review:' + unreadable.id);
    assert.match(lastEdit().text, /Reply to this message with the amount/);
    const labels = lastEdit().reply_markup.inline_keyboard.flat().map((b) => b.text);
    assert.ok(!labels.includes('✅ Log it') && labels.includes('🗑 Dismiss'));

    // Replying "2.5 coffee" logs it against that alert.
    const shownText = lastEdit().text;
    await bot.handleUpdate({ update_id: 4, message: { message_id: 901, chat: { id: 111 }, date: 1, text: '2.5 coffee', reply_to_message: { message_id: shownId(), text: shownText } } });
    assert.match(lastEdit().text, /^✅ Logged −\$2\.50 · Coffee/);
    assert.equal((await repo.getAlert(unreadable.id)).status, 'logged');

    // The other one has a suggestion: "Log it" writes the entry.
    assert.match(lastEdit().text, /Suggested: 🟢 In \+\$6\.50/);
    const logIt = lastEdit().reply_markup.inline_keyboard.flat().find((b) => b.text === '✅ Log it');
    await tap(logIt.callback_data);
    assert.equal((await repo.getAlert(ready.body.alert.id)).status, 'logged');
    assert.match(lastEdit().text, /Nothing waiting for review/);

    // Dismiss
    await call('POST', '/api/alerts', { text: 'Wing Bank' });
    const w = (await repo.listAlerts({ status: 'pending', limit: 50 }))[0];
    await tap(`a:no:${w.id}`);
    assert.equal((await repo.getAlert(w.id)).status, 'dismissed');
  } finally {
    await repo.updateSettings({ autoLogAlerts: settings.autoLogAlerts });
  }
});

test('Telegram loans: lend, they return, borrow, I repay, undo, and retries do not repeat', async () => {
  const { parseLoanText } = await import('../src/loanChat.js');
  assert.deepEqual(parseLoanText('lent Sok 20'), { kind: 'lend', person: 'Sok', amount: 20, cur: 'USD' });
  assert.deepEqual(parseLoanText('I borrowed $50 from Dara Chan'), { kind: 'borrow', person: 'Dara Chan', amount: 50, cur: 'USD' });
  assert.deepEqual(parseLoanText('Sok returned 10'), { kind: 'theyPaid', person: 'Sok', amount: 10, cur: 'USD' });
  assert.deepEqual(parseLoanText('repaid Dara 40000'), { kind: 'iPaid', person: 'Dara', amount: 40000, cur: 'KHR' });
  assert.equal(parseLoanText('Sok returned').amount, null);
  assert.equal(parseLoanText('2.5 coffee'), null);
  assert.equal(parseLoanText('lent Sok'), null);

  sent = []; calls = [];
  let id = 700;
  const say = (text) => bot.handleUpdate({ update_id: id, message: { message_id: id++, chat: { id: 111 }, date: 1, text } });
  const loans = async () => (await call('GET', '/api/loans')).body.filter((l) => l.person === 'Testloan');

  await say('lent Testloan 20');
  assert.match(sent.at(-1).text, /^🤝 You lent Testloan \$20\.00\n🔴 Logged as money out/);
  assert.equal((await loans())[0].dir, 'lent');
  const dup = sent.length;
  await bot.handleUpdate({ update_id: id - 1, message: { message_id: id - 1, chat: { id: 111 }, date: 1, text: 'lent Testloan 20' } }); // same message again
  assert.equal(sent.length, dup);
  assert.equal((await loans()).length, 1);

  await say('Testloan returned 5');
  assert.match(sent.at(-1).text, /^✅ Testloan paid you back \$5\.00\n🟢 Logged as money in\nLeft: \$15\.00/);
  await say('testloan returned');
  assert.match(sent.at(-1).text, /All paid back/);
  await say('Testloan returned 1');
  assert.match(sent.at(-1).text, /doesn't owe you anything/);

  await say('borrowed Testloan 30');
  await say('repaid Testloan 10');
  assert.match(sent.at(-1).text, /^✅ You paid back Testloan \$10\.00\n🔴 Logged as money out\nLeft: \$20\.00/);
  const undo = sent.at(-1).reply_markup.inline_keyboard[0][0].callback_data;
  await bot.handleUpdate({ callback_query: { id: 'u', data: undo, message: { message_id: 5, chat: { id: 111 } } } });
  assert.match(calls.filter((c) => c.method === 'editMessageText').at(-1).body.text, /^↩️ Removed the pay-back of \$10\.00/);
  const borrowed = (await loans()).find((l) => l.dir === 'borrowed');
  assert.equal(borrowed.payments.length, 0);
  await say('repaid Testloan 99');
  assert.match(sent.at(-1).text, /Only \$30\.00 is left/);

  for (const l of await loans()) await call('DELETE', `/api/loans/${l.id}`);
});

test('Telegram loan buttons: pick a name, an amount, pay in full or half, and answer prompts by replying', async () => {
  sent = []; calls = [];
  let id = 800;
  const msgId = 950;
  const last = () => shown().body;
  const flat = (b) => b.reply_markup.inline_keyboard.flat();
  const tap = (data) => bot.handleUpdate({ update_id: id, callback_query: { id: `cb${id++}`, data, message: { message_id: msgId, chat: { id: 111 } } } });
  const loans = async () => (await call('GET', '/api/loans')).body.filter((l) => l.person.startsWith('Btn'));
  const cleanup = async () => { for (const l of await loans()) await call('DELETE', `/api/loans/${l.id}`); };
  await cleanup();

  // Typed name + amount through the prompt (first loan, so no name buttons yet).
  await tap('v:loans');
  assert.deepEqual(flat(last()).slice(0, 2).map((b) => b.text), ['➕ I lent', '➕ I borrowed']);
  await tap('l:new:L');
  assert.match(last().text, /I lent · who\?/);
  assert.match(last().text, /ref new:L$/);
  await bot.handleUpdate({ update_id: id, message: { message_id: id++, chat: { id: 111 }, date: 1, text: 'Btnsok 20', reply_to_message: { message_id: msgId, text: last().text } } });
  assert.match(last().text, /^🤝 You lent Btnsok \$20\.00/);
  let [loan] = await loans();
  assert.equal([loan.dir, loan.amount].join(), 'lent,20');

  // Next time the name is a button, then an amount button.
  await tap('l:new:L');
  const nameBtn = flat(last()).find((b) => b.text === 'Btnsok');
  assert.ok(nameBtn);
  await tap(nameBtn.callback_data);
  assert.match(last().text, /I lent Btnsok · how much\?/);
  const ten = flat(last()).find((b) => b.text === '$10.00');
  await tap(ten.callback_data);
  assert.match(last().text, /^🤝 You lent Btnsok \$10\.00/);
  assert.equal((await loans()).length, 2);
  const again = (await loans()).length;
  await bot.handleUpdate({ update_id: id - 1, callback_query: { id: `cb${id - 1}`, data: ten.callback_data, message: { message_id: msgId, chat: { id: 111 } } } }); // retried tap
  assert.equal((await loans()).length, again);

  // Pay-back buttons: half, then in full; and an amount typed as a reply.
  const first = (await loans()).find((l) => l.amount === 20);
  await tap(`l:pay:${first.id}`);
  assert.match(last().text, /Btnsok owes you \$20\.00/);
  await tap(`l:half:${first.id}`);
  assert.match(last().text, /^✅ Btnsok paid you back \$10\.00[\s\S]*Left: \$10\.00/);
  await tap(`l:pay:${first.id}`);
  await bot.handleUpdate({ update_id: id, message: { message_id: id++, chat: { id: 111 }, date: 1, text: '$4', reply_to_message: { message_id: msgId, text: last().text } } });
  assert.match(last().text, /paid you back \$4\.00[\s\S]*Left: \$6\.00/);
  await tap(`l:full:${first.id}`);
  assert.match(last().text, /All paid back/);
  await tap(`l:pay:${first.id}`);
  assert.match(last().text, /already paid back/);
  await cleanup();
});

test('Telegram loan prompts accept plain typed messages, not only swipe-replies', async () => {
  sent = []; calls = [];
  let id = 900;
  const msgId = 980;
  const last = () => shown().body;
  const tap = (data) => bot.handleUpdate({ update_id: id, callback_query: { id: `pl${id++}`, data, message: { message_id: msgId, chat: { id: 111 } } } });
  const type = (text) => bot.handleUpdate({ update_id: id, message: { message_id: id++, chat: { id: 111 }, date: 1, text } });
  const mine = async () => (await call('GET', '/api/loans')).body.filter((l) => l.person.startsWith('Plain'));
  const cleanup = async () => { for (const l of await mine()) await call('DELETE', `/api/loans/${l.id}`); };
  await cleanup();

  // Just a name, then an amount button: both without replying.
  await tap('l:new:B');
  await type('Plain yi');
  assert.match(last().text, /I borrowed from Plain yi · how much\?/);
  assert.match(last().text, /ref new:B:-$/);
  const fifty = last().reply_markup.inline_keyboard.flat().find((b) => b.text === '$50.00');
  assert.match(fifty.callback_data, /^l:amt:B:-:3$/);
  await tap(fifty.callback_data);
  assert.match(last().text, /^🤝 You borrowed \$50\.00 from Plain yi/);
  assert.equal((await mine()).length, 1);

  // Name and amount in one plain message ("Plain yi 20$").
  await tap('l:new:B');
  await type('Plain zed 20$');
  assert.match(last().text, /^🤝 You borrowed \$20\.00 from Plain zed/);
  assert.equal((await mine()).length, 2);

  // The question is forgotten once answered: a plain amount now is just a quick add / not a loan.
  assert.equal(await bot.repo.getTelegramAsk('111'), null);
  const before = (await mine()).length;
  await type('3 coffee');
  assert.equal((await mine()).length, before);
  assert.match(sent.at(-1).text, /^✅ Added −\$3\.00/);

  // A pay-back amount typed plainly.
  const loan = (await mine()).find((l) => l.person === 'Plain yi');
  await tap(`l:pay:${loan.id}`);
  await type('$20');
  assert.match(last().text, /You paid back Plain yi \$20\.00[\s\S]*Left: \$30\.00/);
  await cleanup();
});

test('Telegram loan question closes after the first reply, even when it is not an answer', async () => {
  sent = []; calls = [];
  let id = 1000;
  const type = (text) => bot.handleUpdate({ update_id: id, message: { message_id: id++, chat: { id: 111 }, date: 1, text } });
  await bot.handleUpdate({ update_id: id, callback_query: { id: `cq${id++}`, data: 'l:new:L', message: { message_id: 990, chat: { id: 111 } } } });
  assert.ok(await bot.repo.getTelegramAsk('111'));
  await type('3 coffee'); // not a name: a normal quick add, and the question is gone
  assert.match(sent.at(-1).text, /^✅ Added −\$3\.00/);
  assert.equal(await bot.repo.getTelegramAsk('111'), null);
  const before = (await call('GET', '/api/loans')).body.length;
  await type('Grab ride'); // would have become a loan name if the question were still open
  assert.equal((await call('GET', '/api/loans')).body.length, before);
});

test('Telegram loans: everyday wording only counts when the person has an open loan; expired buttons ask again', async () => {
  const { parseLoanText } = await import('../src/loanChat.js');
  assert.equal(parseLoanText('I paid Wordy 20').weak, true);
  assert.equal(parseLoanText('Wordy pay back 10').kind, 'theyPaid');
  assert.equal(parseLoanText('Wordy paid me 10').weak, true);
  sent = []; calls = [];
  let id = 1100;
  const say = (text) => bot.handleUpdate({ update_id: id, message: { message_id: id++, chat: { id: 111 }, date: 1, text } });
  const mine = async () => (await call('GET', '/api/loans')).body.filter((l) => l.person === 'Wordy');
  // No loan yet: "paid Wordy 5" is not a loan message, so it is not answered as one.
  await say('paid Wordy 5');
  assert.ok(!sent.some((m) => /owe/.test(m.text)));
  await say('borrowed Wordy 30');
  await say('paid Wordy 5');
  assert.match(sent.at(-1).text, /^✅ You paid back Wordy \$5\.00[\s\S]*Left: \$25\.00/);
  await say('I returned Wordy 5');
  assert.match(sent.at(-1).text, /Left: \$20\.00/);
  // A name button tapped after the question expired asks again.
  await bot.repo.setTelegramAsk('111', null);
  await bot.handleUpdate({ update_id: id, callback_query: { id: `ex${id++}`, data: 'l:amt:B:-:3', message: { message_id: 995, chat: { id: 111 } } } });
  assert.match(calls.filter((c) => c.method === 'editMessageText').at(-1).body.text, /I borrowed · who\?/);
  for (const l of await mine()) await call('DELETE', `/api/loans/${l.id}`);
});

test('flood protection: per-chat limit, Telegram 429 pause, repeated webhook updates and summary sent once', async () => {
  const log = { error() {}, info() {} };
  let sentNow = 0, floodReply = false;
  const fetchFlood = async (url, init = {}) => {
    const body = JSON.parse(init.body || '{}');
    if (url.endsWith('/sendMessage')) {
      if (floodReply) return { json: async () => ({ ok: false, error_code: 429, description: 'Too Many Requests: retry after 5', parameters: { retry_after: 5 } }) };
      sentNow += 1;
    }
    return { json: async () => ({ ok: true, result: { message_id: 1, body } }) };
  };
  await repo.setTelegramBlock(0);
  const guarded = new TelegramBot({ token: 'fake', chatIds: ['777'], tz: TZ, repo, fetchImpl: fetchFlood, log, limits: { max: 3, perMs: 60000 } });
  for (let i = 0; i < 3; i++) await guarded.send(`msg ${i}`, '777');
  await assert.rejects(() => guarded.send('one too many', '777'), /too many messages/);
  assert.equal(sentNow, 3, 'the fourth message never reached Telegram');
  await guarded.send('other chat is separate', '778');
  assert.equal(sentNow, 4);

  // Telegram says 429: everything stops until its retry-after has passed.
  floodReply = true;
  await assert.rejects(() => guarded.send('hi', '779'), /Too Many Requests/);
  floodReply = false;
  const before = sentNow;
  await assert.rejects(() => guarded.send('still paused', '780'), /paused/);
  assert.equal(sentNow, before);
  await repo.setTelegramBlock(0);
  await guarded.send('after the pause', '781');
  assert.equal(sentNow, before + 1);

  // The same webhook update delivered twice is handled once.
  assert.equal(await guarded.claimUpdate({ update_id: 555000111 }), true);
  assert.equal(await guarded.claimUpdate({ update_id: 555000111 }), false);
  assert.equal(await guarded.claimUpdate({}), true);

  // A daily summary whose "sent" mark cannot be saved is not repeated every minute: the day is marked first.
  const order = [];
  const fakeRepo = {
    ...repo,
    getSettings: async () => ({ summaryEnabled: true, summaryTime: '00:00', lastSummaryDate: '2000-01-01', rate: 4000 }),
    updateSettings: async (p) => { order.push(['save', p.lastSummaryDate]); },
  };
  const fakeBot = { connected: true, send: async () => { order.push(['send']); } };
  await createScheduler({ repo: fakeRepo, bot: fakeBot, tz: TZ, log }).tick();
  assert.equal(order[0][0], 'save');
  assert.equal(order[1][0], 'send');
});

test('Telegram ignores plain text that is not a bank alert, but keeps forwarded and real alerts', async () => {
  sent = [];
  const pendingBefore = await repo.countPendingAlerts();
  let id = 1200;
  const say = (text, extra = {}) => bot.handleUpdate({ update_id: id, message: { message_id: id++, chat: { id: 111 }, date: Math.floor(Date.now() / 1000), text, ...extra } });
  await say('hello there');
  await say('Grab ride');
  await say('ah yi 50$');
  assert.equal(sent.length, 0);
  assert.equal(await repo.countPendingAlerts(), pendingBefore);
  // Forwarded text is still kept for review, even when it is not recognised.
  await say('some odd message', { forward_origin: { date: 1765595000 } });
  assert.match(sent.at(-1).text, /Needs a check/);
  assert.equal(await repo.countPendingAlerts(), pendingBefore + 1);
  // A typed real alert is still read.
  await say('$4.00 paid by Test Person (*9) on Dec 13, 10:00 AM via ABA PAY. Trx. ID: 99887711');
  assert.match(sent.at(-1).text, /^🟢 Logged money in: \+\$4\.00/);
  for (const a of await repo.listAlerts({ status: 'pending', limit: 50 })) if (a.rawText === 'some odd message') await repo.setAlertStatus(a.id, 'dismissed');
});

test('a transfer between your own accounts is filed as "Own transfer" and not counted', async () => {
  const post = (body) => fetch(`${base}/api/ingest`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ingest-token': 'sms-token-456' }, body: JSON.stringify(body) }).then((r) => r.json());
  const month = async () => (await call('GET', '/api/entries?month=2026-12')).body;
  const { sums } = await import('../src/format.js');
  const before = sums(await month());
  sent.length = 0;
  // Out of Wing, then into ACLEDA a few seconds later, with the name written in the other order.
  const out = await post({ text: 'Wing Bank\nTransferred to LOUM TESTER\nAmount: - $7.31\nFrom Account: 1', bank: 'Wing', notificationAt: '2026-12-16T08:43:00+00:00' });
  assert.equal(out.status, 'logged');
  assert.equal(out.entry.cat, 'Transfer');
  const inn = await post({ text: 'KHQR Payment ACLEDA mobile\nReceived  7.31 USD from TESTER LOUM,Wing Bank (Cambodia) Plc by KHQR,on 16-Dec-2026 03:44PM,  (Hash. 77aa77aa).', bank: 'ACLEDA' });
  assert.equal(inn.status, 'logged');
  assert.equal(inn.entry.cat, 'Own transfer');
  assert.match(sent.at(-1).text, /^↔️ Moved \$7\.31 between your own accounts: Wing → ACLEDA/);
  const rows = (await month()).filter((e) => e.amount === 7.31);
  assert.deepEqual(rows.map((e) => e.cat), ['Own transfer', 'Own transfer']);
  assert.deepEqual(sums(await month()), before, 'neither half is counted');

  // A different person, the same bank, or a far-apart time is not a match.
  const other = await post({ text: 'KHQR Payment ACLEDA mobile\nReceived  7.31 USD from SOMEONE ELSE,ABA Bank by KHQR,on 16-Dec-2026 03:45PM,  (Hash. 88bb88bb).', bank: 'ACLEDA' });
  assert.equal(other.entry.cat, 'Transfer');
  for (const e of (await month()).filter((x) => x.amount === 7.31)) await call('DELETE', `/api/entries/${e.id}`);
});

test('a phone notification with no amount and no reference is ignored, but an unreadable payment still goes to Review', async () => {
  const post = (body) => fetch(`${base}/api/ingest`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ingest-token': 'sms-token-456' }, body: JSON.stringify(body) }).then((r) => r.json());
  const pendingBefore = await repo.countPendingAlerts();
  sent.length = 0;
  assert.equal((await post({ text: 'ACLEDA', bank: 'ACLEDA' })).status, 'ignored');
  assert.equal((await post({ text: 'Get 10% cashback this weekend. Open the app to learn more.', bank: 'Wing' })).status, 'ignored');
  assert.equal(await repo.countPendingAlerts(), pendingBefore);
  assert.equal(sent.length, 0);
  // Has an amount but the direction is unclear: a person still has to look at it.
  const odd = await post({ text: 'ACLEDA mobile\nSomething happened with 12.34 USD', bank: 'ACLEDA' });
  assert.equal(odd.status, 'pending');
  await repo.setAlertStatus(odd.alert.id, 'dismissed');
});

test('a bank that goes quiet for three days gets one Telegram warning', async () => {
  const { checkQuietBanks } = await import('../src/quietBank.js');
  const day = 24 * 60 * 60 * 1000, t0 = Date.parse('2026-12-20T09:00:00Z');
  const ids = [];
  for (const [i, at] of ['2026-12-10T05:00:00.000Z', '2026-12-12T05:00:00.000Z'].entries()) {
    const a = await repo.createAlert({ rawText: `quiet test ${i}`, channel: 'sms', status: 'pending', parsed: { bank: 'QuietTestBank' }, dedupeKey: `quiet:${i}` });
    db.prepare('UPDATE alerts SET received_at = ? WHERE id = ?').run(at, a.id);
    ids.push(a.id);
  }
  const sentTo = [];
  const bot = { send: async (m) => { sentTo.push(m); } };
  assert.deepEqual((await checkQuietBanks(repo, bot, { now: t0 - 8 * day })).filter((b) => b === 'QuietTestBank'), [], 'two days is not quiet yet');
  assert.ok((await checkQuietBanks(repo, bot, { now: t0 })).includes('QuietTestBank'));
  assert.match(sentTo.find((m) => m.includes('QuietTestBank')), /^🔕 QuietTestBank has sent nothing for 8 days/);
  assert.ok(!(await checkQuietBanks(repo, bot, { now: t0 + day })).includes('QuietTestBank'), 'warns once per silence');
  for (const id of ids) db.prepare('DELETE FROM alerts WHERE id = ?').run(id);
});

test('turning the Shortcut switch off makes the server ignore Shortcut notifications', async () => {
  const post = (body) => fetch(`${base}/api/ingest`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ingest-token': 'sms-token-456' }, body: JSON.stringify(body) }).then((r) => r.json());
  const text = 'Received from SWITCH TESTER\nAmount: $1.11\nSender Bank: ABA\nRef: SWITCHOFF1';
  assert.equal((await call('GET', '/api/settings')).body.shortcutEnabled, true);
  await call('PUT', '/api/settings', { shortcutEnabled: false });
  try {
    sent.length = 0;
    assert.equal((await post({ text, bank: 'Wing' })).status, 'off');
    assert.equal(sent.length, 0);
    assert.equal((await call('GET', '/api/entries?month=2026-12')).body.some((e) => e.amount === 1.11), false);
    const pasted = await call('POST', '/api/alerts', { text });
    assert.equal(pasted.body.status, 'logged', 'the paste box still works');
    await repo.deleteEntry(pasted.body.entry.id);
  } finally {
    await call('PUT', '/api/settings', { shortcutEnabled: true });
  }
  const back = await post({ text: 'Received from SWITCH TESTER\nAmount: $1.12\nSender Bank: ABA\nRef: SWITCHON1', bank: 'Wing' });
  assert.equal(back.status, 'logged');
  await repo.deleteEntry(back.entry.id);
});

test('a chat added in Settings can use the bot, and a stranger shows up as a request', async () => {
  const bot2 = new TelegramBot({ token: 't', chatIds: ['111'], tz: TZ, repo, fetchImpl: async (url, o) => {
    const body = JSON.parse(o.body);
    if (String(url).endsWith('sendMessage')) sent.push(body);
    return { ok: true, json: async () => ({ ok: true, result: { message_id: 1 } }) };
  } });
  const say = (chat, text, extra = {}) => bot2.handleUpdate({ update_id: Math.random(), message: { message_id: 7, chat: { id: chat, type: 'private', first_name: 'Dara', ...extra }, text } });
  sent.length = 0;
  await say(999001, 'hello there');
  assert.equal(sent.length, 0, 'strangers get no reply');
  let s = await repo.getSettings();
  assert.deepEqual(s.telegramRequests.map((r) => [r.id, r.name]), [['999001', 'Dara']]);
  assert.equal((await call('PUT', '/api/settings', { telegramChats: ['abc'] })).status, 400);
  const put = await call('PUT', '/api/settings', { telegramChats: ['999001'], telegramRequests: [{ id: '5' }] });
  assert.deepEqual(put.body.telegramChats, ['999001']);
  assert.deepEqual(put.body.telegramRequests, [], 'allowing a chat clears its request');
  await say(999001, '/start');
  assert.ok(sent.some((m) => String(m.chat_id) === '999001'), 'the allowed chat gets answers');
  await call('PUT', '/api/settings', { telegramChats: [] });
  sent.length = 0;
  await say(999001, '/start');
  assert.equal(sent.length, 0, 'removed chats are silent again');
  await call('PUT', '/api/settings', { clearTelegramRequests: true });
});

test('loans: an incoming bank alert from the borrower is matched as a payback', async () => {
  const today = localNow(TZ).date;
  const L = (await call('POST', '/api/loans', { person: 'Vanna', dir: 'lent', amount: 12.34, cur: 'USD', date: addDays(today, -5) })).body;
  const other = await call('POST', '/api/alerts', { text: 'You received 7.77 USD from SOKHA PICH to your account ***123 on Dec 13, 2026 11:20 AM. Trx. ID: 70001111' });
  assert.equal(other.body.status, 'logged');
  assert.equal((await call('GET', `/api/loans/${L.id}`)).body.paid, 0); // unrelated money in is left alone
  const r = await call('POST', '/api/alerts', { text: 'You received 12.34 USD from VANNA LIM to your account ***123 on Dec 13, 2026 11:20 AM. Trx. ID: 70002222' });
  assert.equal(r.body.status, 'logged');
  const after = (await call('GET', `/api/loans/${L.id}`)).body;
  assert.deepEqual([after.settled, after.paid, after.payments.length], [true, 12.34, 1]);
  assert.equal(after.payments[0].entryId, r.body.entry.id);
});

test('telegram: /bakong learns the account from your own QR and /qr sends a payback QR photo', async () => {
  let id = 9000;
  const say = (text) => bot.handleUpdate({ update_id: id, message: { message_id: id++, chat: { id: 111 }, date: 1, text } });
  const today = localNow(TZ).date;
  // A Wing-style static QR (made up): the shared wing_khqr@wing ID plus an account number inside tag 30.
  const body = '000201010211' + '3042' + '0014wing_khqr@wing' + '0109100000001' + '0207WINGPAY' + '5204599953031165802KH5911TEST PERSON6010Phnom Penh' + '6304';
  const wingQr = body + crc16(body);
  await say('/qr');
  assert.ok(sent.at(-1).text.length > 0); // "nobody owes you" or "first tell me where to receive"
  await call('POST', '/api/loans', { person: 'Qrtest', dir: 'lent', amount: 40000, cur: 'KHR', date: addDays(today, -2) });
  await say('/qr Qrtest');
  assert.match(sent.at(-1).text, /\/bakong/); // no account yet
  await say('/bakong 000201notaqr');
  assert.match(sent.at(-1).text, /valid KHQR/);
  await say(`/bakong ${wingQr}`);
  assert.match(sent.at(-1).text, /Saved your riel account/);
  assert.ok(calls.some((c) => c.method === 'deleteMessage')); // the pasted text is removed from the chat
  const accts = (await call('GET', '/api/settings')).body.bakongAccts;
  assert.equal(accts.KHR.id, 'wing_khqr@wing');
  assert.ok(accts.KHR.acct.includes('0109100000001'));
  const before = photos.length;
  await say('/qr Qrtest 5000');
  const p = photos.at(-1);
  assert.equal(photos.length, before + 1);
  assert.match(p.caption, /Qrtest pays/);
  const bytes = new Uint8Array(await p.file.arrayBuffer());
  assert.deepEqual([...bytes.slice(1, 4)], [80, 78, 71]); // a PNG
  await say('/qr Qrtest 99999999');
  assert.match(sent.at(-1).text, /is left to pay back/);
  assert.equal(photos.length, before + 1);
  // One bank QR receives both currencies: the riel QR also serves a USD loan (an exact-amount QR in USD).
  await call('POST', '/api/loans', { person: 'Usdtest', dir: 'lent', amount: 5, cur: 'USD', date: addDays(today, -1) });
  const beforeUsd = photos.length;
  await say('/qr Usdtest');
  assert.equal(photos.length, beforeUsd + 1);
  assert.match(photos.at(-1).caption, /Usdtest pays \$5\.00/);
});

test('Telegram loans: tapping I lent sends a fresh screen, deletes the tapped one and remembers the new message for the answer', async () => {
  calls = []; sent = [];
  const tappedId = 4242;
  await bot.handleUpdate({ update_id: 5000, callback_query: { id: 'fresh1', data: 'l:new:L', message: { message_id: tappedId, chat: { id: 111 } } } });
  assert.equal(calls.filter((c) => c.method === 'editMessageText').length, 0);
  const screen = calls.filter((c) => c.method === 'sendMessage').at(-1);
  assert.match(screen.body.text, /I lent · who\?/);
  assert.ok(calls.some((c) => c.method === 'deleteMessage' && c.body.message_id === tappedId));
  assert.equal((await bot.repo.getTelegramAsk('111')).messageId, screen.id);
  await bot.repo.setTelegramAsk('111', null);
});

test('telegram: tapping the name of someone who owes you shows your QR; unmatched money in asks who paid, and partial paybacks add up', async () => {
  let id = 9500;
  const say = (text) => bot.handleUpdate({ update_id: id, message: { message_id: id++, chat: { id: 111 }, date: 1, text } });
  const tapMsg = (data, mid = 777) => bot.handleUpdate({ update_id: id, callback_query: { id: `sq${id++}`, data, message: { message_id: mid, chat: { id: 111 }, text: 'x' } } });
  const today = localNow(TZ).date;
  const L = (await call('POST', '/api/loans', { person: 'Ahtest', dir: 'lent', amount: 15, cur: 'USD', date: addDays(today, -1) })).body;

  // Only a riel QR saved: it is still shown for a USD loan.
  const kbody = '000201010211' + '3042' + '0014wing_khqr@wing' + '0109100000003' + '0207WINGPAY' + '5204599953031165802KH5911TEST PERSON6010Phnom Penh' + '6304';
  await say(`/bakong ${kbody + crc16(kbody)}`);
  const photosBefore = photos.length;
  calls = []; sent = [];
  await tapMsg(`l:pay:${L.id}`);
  assert.equal(photos.length, photosBefore + 1);
  assert.match(photos.at(-1).caption, /Ahtest owes you \$15\.00/); // no currency warning: one QR serves both
  assert.doesNotMatch(photos.at(-1).caption, /This QR receives/);

  // Save a USD QR (a made-up Wing-style static QR), then tap the name again.
  const body = '000201010211' + '3042' + '0014wing_khqr@wing' + '0109100000002' + '0207WINGPAY' + '5204599953038405802KH5911TEST PERSON6010Phnom Penh' + '6304';
  const usdQr = body + crc16(body);
  await say(`/bakong ${usdQr}`);
  assert.equal((await call('GET', '/api/settings')).body.bakongAccts.USD.qr, usdQr);
  calls = []; sent = [];
  await tapMsg(`l:pay:${L.id}`);
  const p = photos.at(-1);
  assert.equal(photos.length, photosBefore + 2);
  assert.match(p.caption, /Ahtest owes you \$15\.00/);
  assert.doesNotMatch(p.caption, /This QR receives/);
  assert.match(p.markup, /l:rec:/);
  assert.ok(calls.some((c) => c.method === 'deleteMessage' && c.body.message_id === 777)); // the tapped name screen is replaced
  // "Record it by hand" still opens the usual pay-back screen.
  calls = []; sent = [];
  await tapMsg(`l:rec:${L.id}`);
  assert.ok(sent.some((m) => /ref pay:/.test(m.text)));

  // Money in from someone the app cannot match: it asks who paid.
  sent = [];
  await say('You received 4.00 USD from SOKHA PICH to your account ***123 on Dec 13, 2026 11:20 AM. Trx. ID: 80001111');
  const ask = sent.at(-1);
  assert.match(ask.text, /payback from someone you lent to/);
  const yes = ask.reply_markup.inline_keyboard.flat().find((b) => /Ahtest/.test(b.text));
  assert.match(yes.callback_data, /^l:cm:/);
  assert.ok(ask.reply_markup.inline_keyboard.flat().some((b) => /No, not a payback/.test(b.text)));
  calls = [];
  await tapMsg(yes.callback_data, 778);
  const done = calls.filter((c) => c.method === 'editMessageText').at(-1).body;
  assert.match(done.text, /Ahtest paid back \$4\.00 · \$11\.00 left/);
  let loan = (await call('GET', `/api/loans/${L.id}`)).body;
  assert.deepEqual([loan.paid, loan.left], [4, 11]);
  await tapMsg(yes.callback_data, 778); // a retried tap does not add it twice
  assert.equal((await call('GET', `/api/loans/${L.id}`)).body.paid, 4);

  // The borrower's own name matches: recorded automatically, and an overpayment only counts up to what is left.
  sent = [];
  await say('You received 20.00 USD from AHTEST HONG to your account ***123 on Dec 13, 2026 11:25 AM. Trx. ID: 80002222');
  assert.match(sent.at(-1).text, /Ahtest paid back \$11\.00 · all paid back/);
  loan = (await call('GET', `/api/loans/${L.id}`)).body;
  assert.deepEqual([loan.settled, loan.paid], [true, 15]);
});

test('telegram: send your bank QR as a picture; it is read, saved, and your own picture is shown when you tap a borrower', async () => {
  const QRCode = (await import('qrcode')).default;
  const { PNG } = await import('pngjs');
  const jpeg = (await import('jpeg-js')).default;
  let id = 9800;
  const say = (text) => bot.handleUpdate({ update_id: id, message: { message_id: id++, chat: { id: 111 }, date: 1, text } });
  const sendPhoto = (fileId) => bot.handleUpdate({ update_id: id, message: { message_id: id++, chat: { id: 111 }, date: 1, photo: [{ file_id: 'small', width: 90, height: 90 }, { file_id: fileId, width: 900, height: 1280 }] } });
  const body = '000201010211' + '3042' + '0014wing_khqr@wing' + '0109100000004' + '0207WINGPAY' + '5204599953038405802KH5910PIC PERSON6010Phnom Penh' + '6304';
  const staticQr = body + crc16(body);
  const png = await QRCode.toBuffer(staticQr, { margin: 4, width: 700, errorCorrectionLevel: 'H' });
  fakeFiles['qrpic-png-0001'] = png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength);
  const raw = PNG.sync.read(png);
  const jpg = jpeg.encode({ data: raw.data, width: raw.width, height: raw.height }, 85).data;
  fakeFiles['qrpic-jpg-0001'] = jpg.buffer.slice(jpg.byteOffset, jpg.byteOffset + jpg.byteLength);
  const notQr = await QRCode.toBuffer('hello, not a bank code', { margin: 4, width: 400 });
  fakeFiles['notkhqr-0000001'] = notQr.buffer.slice(notQr.byteOffset, notQr.byteOffset + notQr.byteLength);

  // A picture that is not a QR, and a QR that is not a bank code.
  sent = [];
  await bot.handleUpdate({ update_id: id, message: { message_id: id++, chat: { id: 111 }, date: 1, photo: [{ file_id: 'x' }] } });
  assert.match(sent.at(-1).text, /can't read pictures/);
  await sendPhoto('notkhqr-0000001');
  assert.match(sent.at(-1).text, /not a bank KHQR code/);

  // The real thing, as a JPEG (what Telegram usually sends) and as a PNG.
  await sendPhoto('qrpic-jpg-0001');
  assert.match(sent.at(-1).text, /Saved your USD QR: PIC PERSON/);
  let acct = (await call('GET', '/api/settings')).body.bakongAccts.USD;
  assert.equal(acct.qr, staticQr);
  assert.equal(acct.photo, 'qrpic-jpg-0001');
  await sendPhoto('qrpic-png-0001');
  assert.equal((await call('GET', '/api/settings')).body.bakongAccts.USD.photo, 'qrpic-png-0001');

  // Tapping the borrower's name draws a card (amount, name, dates) around your saved QR, and the QR still scans.
  const today = localNow(TZ).date;
  const L = (await call('POST', '/api/loans', { person: 'Picloan', dir: 'lent', amount: 8, cur: 'USD', date: addDays(today, -1) })).body;
  calls = []; sent = []; const photosBeforeCard = photos.length;
  await bot.handleUpdate({ update_id: id, callback_query: { id: `pq${id++}`, data: `l:pay:${L.id}`, message: { message_id: 888, chat: { id: 111 }, text: 'x' } } });
  assert.equal(photos.length, photosBeforeCard + 1);
  const card = photos.at(-1);
  assert.match(card.caption, /Picloan owes you \$8\.00/);
  const { decodeQrFromImage } = await import('../src/qrImage.js');
  assert.equal(await decodeQrFromImage(new Uint8Array(await card.file.arrayBuffer())), staticQr);
  assert.ok(calls.some((c) => c.method === 'deleteMessage' && c.body.message_id === 888));
});

test('loans: one payback logged by hand and by the bank alert counts once, in either order', async () => {
  const entriesOn = async (amount) => (await call('GET', '/api/entries?from=2026-12-12&to=2026-12-14')).body.filter((e) => e.amount === amount);
  // Hand first, alert second.
  const A = (await call('POST', '/api/loans', { person: 'Twinone', dir: 'lent', amount: 31.11, cur: 'USD', date: '2026-12-01' })).body;
  await call('POST', `/api/loans/${A.id}/payments`, { amount: 10.11, date: '2026-12-13', logMoney: true });
  const r = await call('POST', '/api/alerts', { text: 'You received 10.11 USD from TWINONE KIM to your account ***123 on Dec 13, 2026 11:20 AM. Trx. ID: 70003001' });
  let a = (await call('GET', `/api/loans/${A.id}`)).body;
  assert.deepEqual([a.paid, a.payments.length], [10.11, 1]);
  assert.equal(a.payments[0].entryId, r.body.entry.id); // now points at the bank's entry
  assert.equal((await entriesOn(10.11)).length, 1); // the hand copy is gone
  // Alert first (nobody matched), hand second: the hand record takes the bank's entry.
  const B = (await call('POST', '/api/loans', { person: 'Twintwo', dir: 'lent', amount: 32.22, cur: 'USD', date: '2026-12-01' })).body;
  const r2 = await call('POST', '/api/alerts', { text: 'You received 10.22 USD from SOMEONE ELSE to your account ***123 on Dec 13, 2026 11:21 AM. Trx. ID: 70003002' });
  await call('POST', `/api/loans/${B.id}/payments`, { amount: 10.22, date: '2026-12-13', logMoney: true });
  const b = (await call('GET', `/api/loans/${B.id}`)).body;
  assert.equal(b.payments[0].entryId, r2.body.entry.id);
  assert.equal((await entriesOn(10.22)).length, 1);
});

test('loans: lending logged by hand and the bank alert for sending it count once', async () => {
  const today = localNow(TZ).date;
  const L = (await call('POST', '/api/loans', { person: 'Lendtwin', dir: 'lent', amount: 13.31, cur: 'USD', date: today, logMoney: true })).body;
  const r = await call('POST', '/api/alerts', { text: 'ABA: You paid USD 13.31 to LENDTWIN KIM. Trx. ID: 70005001' });
  assert.equal(r.body.status, 'logged');
  assert.equal((await call('GET', `/api/loans/${L.id}`)).body.entryId, r.body.entry.id);
  const outs = (await call('GET', `/api/entries?from=${addDays(today, -1)}&to=${addDays(today, 1)}`)).body.filter((e) => e.amount === 13.31);
  assert.equal(outs.length, 1);
  assert.equal(outs[0].cat, 'Loan');
});

test('loans: removing a payback that came from a bank alert keeps the bank money', async () => {
  const L = (await call('POST', '/api/loans', { person: 'Keepme', dir: 'lent', amount: 14.41, cur: 'USD', date: '2026-12-01' })).body;
  const r = await call('POST', '/api/alerts', { text: 'You received 14.41 USD from KEEPME SOK to your account ***123 on Dec 13, 2026 11:22 AM. Trx. ID: 70004001' });
  const p = (await call('GET', `/api/loans/${L.id}`)).body.payments[0];
  assert.equal(p.entryId, r.body.entry.id);
  await call('DELETE', `/api/loans/${L.id}/payments/${p.id}`);
  const e = await call('GET', `/api/entries/${r.body.entry.id}`);
  assert.equal(e.status, 200);
  assert.notEqual(e.body.cat, 'Loan');
  assert.equal((await call('GET', `/api/loans/${L.id}`)).body.paid, 0);
  // Deleting a loan also keeps the bank's money but removes the entries the loan made itself.
  const M = (await call('POST', '/api/loans', { person: 'Keeptoo', dir: 'lent', amount: 9.99, cur: 'USD', date: '2026-12-01', logMoney: true })).body;
  const r2 = await call('POST', '/api/alerts', { text: 'You received 3.33 USD from KEEPTOO SOK to your account ***123 on Dec 13, 2026 11:23 AM. Trx. ID: 70004002' });
  await call('DELETE', `/api/loans/${M.id}`);
  assert.equal((await call('GET', `/api/entries/${r2.body.entry.id}`)).status, 200);
  assert.equal((await call('GET', `/api/entries/${M.entryId}`)).status, 404);
});

test('loans: a short name like "Ah Zu" matches the payer by name', async () => {
  const L = (await call('POST', '/api/loans', { person: 'Ah Zu', dir: 'lent', amount: 16.61, cur: 'USD', date: '2026-12-01' })).body;
  await call('POST', '/api/alerts', { text: 'You received 5.00 USD from AH ZU to your account ***123 on Dec 13, 2026 11:24 AM. Trx. ID: 70006001' });
  assert.equal((await call('GET', `/api/loans/${L.id}`)).body.paid, 5);
  await call('POST', '/api/alerts', { text: 'You received 5.00 USD from ZU KHAN to your account ***123 on Dec 13, 2026 11:25 AM. Trx. ID: 70006002' });
  assert.equal((await call('GET', `/api/loans/${L.id}`)).body.paid, 5); // only part of the name: not matched
});

test('telegram: riel paid on a dollar loan is offered (with your rate) and counted converted; a repeat hand record asks first', async () => {
  let id = 95000;
  const say = (text) => bot.handleUpdate({ update_id: id, message: { message_id: id++, chat: { id: 111 }, date: 1, text } });
  const tap = (data) => bot.handleUpdate({ update_id: id, callback_query: { id: `cx${id++}`, data, message: { message_id: 779, chat: { id: 111 }, text: 'x' } } });
  const L = (await call('POST', '/api/loans', { person: 'Rielpay', dir: 'lent', amount: 20, cur: 'USD', date: '2026-12-01' })).body;
  await call('PUT', '/api/settings', { rate: 0 });
  sent = [];
  await say('You received 40,000 KHR from NOBODY KNOWN to your account ***123 on Dec 13, 2026 11:30 AM. Trx. ID: 70007001');
  assert.ok(!(sent.at(-1).reply_markup?.inline_keyboard || []).flat().some((b) => /Rielpay/.test(b.text))); // no rate: not offered
  await call('PUT', '/api/settings', { rate: 4000 });
  sent = [];
  await say('You received 40,000 KHR from NOBODY KNOWN to your account ***123 on Dec 13, 2026 11:31 AM. Trx. ID: 70007002');
  const btn = sent.at(-1).reply_markup.inline_keyboard.flat().find((b) => /Rielpay/.test(b.text));
  assert.match(btn.text, /USD loan/);
  await tap(btn.callback_data);
  let loan = (await call('GET', `/api/loans/${L.id}`)).body;
  assert.deepEqual([loan.paid, loan.left], [10, 10]);
  assert.match(loan.payments[0].note, /40,000 ៛ at 4,000 riel per \$1/);
  await call('PUT', '/api/settings', { rate: 0 });

  // A same-day bank payback, then "record it by hand" for the same amount: the bot asks before counting it twice.
  const today = localNow(TZ).date;
  const M = (await call('POST', '/api/loans', { person: 'Askagain', dir: 'lent', amount: 30, cur: 'USD', date: '2026-12-01' })).body;
  await call('POST', '/api/alerts', { text: 'ABA: You received USD 7.00 from ASKAGAIN TEST. Trx. ID: 70008001' });
  assert.equal((await call('GET', `/api/loans/${M.id}`)).body.paid, 7);
  sent = []; calls = [];
  await bot.loanChat({ kind: 'theyPaid', person: 'Askagain', amount: 7, cur: 'USD' }, 111, 95999);
  const q = [...sent, ...calls.map((c) => c.body)].reverse().find((m) => /already recorded from your bank alert/.test(m?.text || ''));
  assert.ok(q, 'asks before recording the same money twice');
  assert.equal((await call('GET', `/api/loans/${M.id}`)).body.paid, 7);
  const again = q.reply_markup.inline_keyboard.flat().find((b) => /another/.test(b.text));
  await tap(again.callback_data); // "Yes, another $7.00" records the second payment
  assert.equal((await call('GET', `/api/loans/${M.id}`)).body.paid, 14);
  void today;
});

test('loans: a matched payback does not teach that the payer\'s later money is a loan', async () => {
  await call('POST', '/api/loans', { person: 'Learny', dir: 'lent', amount: 21.21, cur: 'USD', date: '2026-12-01' });
  const first = await call('POST', '/api/alerts', { text: 'You received 21.21 USD from LEARNY TEST to your account ***123 on Dec 13, 2026 11:40 AM. Trx. ID: 70009001' });
  assert.equal(first.body.entry.cat, 'Loan'); // matched as the payback
  const next = await call('POST', '/api/alerts', { text: 'You received 3.00 USD from LEARNY TEST to your account ***123 on Dec 13, 2026 11:41 AM. Trx. ID: 70009002' });
  assert.notEqual(next.body.entry.cat, 'Loan');
});

test('telegram: the payback QR picture is deleted once that loan gets paid', async () => {
  const today = localNow(TZ).date;
  const L = (await call('POST', '/api/loans', { person: 'Qrgone', dir: 'lent', amount: 70, cur: 'USD', date: addDays(today, -2) })).body;
  const other = (await call('POST', '/api/loans', { person: 'Qrstays', dir: 'lent', amount: 9, cur: 'USD', date: addDays(today, -2) })).body;
  let id = 9900;
  const tapMsg = (data) => bot.handleUpdate({ update_id: id, callback_query: { id: `qg${id++}`, data, message: { message_id: 4400, chat: { id: 111 } } } });
  const body = '000201010211' + '3042' + '0014wing_khqr@wing' + '0109100000002' + '0207WINGPAY' + '5204599953038405802KH5911TEST PERSON6010Phnom Penh' + '6304';
  await bot.handleUpdate({ update_id: id, message: { message_id: id++, chat: { id: 111 }, date: 1, text: `/bakong ${body + crc16(body)}` } });
  await tapMsg(`l:pay:${other.id}`);
  const otherQr = nextId;
  await tapMsg(`l:pay:${L.id}`);
  const qr = nextId;
  assert.match(photos.at(-1).caption, /Qrgone owes you \$70\.00/);

  // A part paid by bank alert: the QR showing the old $70 goes away.
  calls = [];
  const r = await call('POST', '/api/alerts', { text: 'You received 20.00 USD from QRGONE TEST to your account ***123 on Dec 13, 2026 11:20 AM. Trx. ID: 70077001' });
  assert.equal(r.body.entry.cat, 'Loan');
  const deleted = () => calls.filter((c) => c.method === 'deleteMessage').map((c) => c.body.message_id);
  assert.deepEqual(deleted(), [qr]);

  // A new QR for the $50 left, then the rest paid in the app: that QR goes too, the other loan's QR stays.
  await tapMsg(`l:pay:${L.id}`);
  const qr2 = nextId;
  calls = [];
  const done = (await call('POST', `/api/loans/${L.id}/payments`, { amount: 50 })).body;
  assert.equal(done.settled, true);
  assert.deepEqual(deleted(), [qr2]);
  assert.ok(!deleted().includes(otherQr));

  // Deleting a loan takes its QR down as well, and only once.
  calls = [];
  assert.equal((await call('DELETE', `/api/loans/${other.id}`)).status, 204);
  assert.deepEqual(deleted(), [otherQr]);
  calls = [];
  await call('POST', '/api/alerts', { text: 'You received 1.00 USD from NOBODY ELSE to your account ***123 on Dec 13, 2026 11:30 AM. Trx. ID: 70077002' });
  assert.deepEqual(deleted(), []);
});
