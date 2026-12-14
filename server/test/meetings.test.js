// Meeting transcriber: API, translation retry, edits, uploads and exports. Azure/Google are faked; nothing leaves the machine.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { connect } from '../src/db.js';
import { createRepo } from '../src/repo.js';
import { createApp } from '../src/app.js';
import { translateWithRetry, detectLang, AzureTranslator, GoogleTranslator } from '../src/meetings/translator.js';
import { toSrt, toTxt } from '../src/meetings/export.js';

const TOKEN = 'test-access-code-123';
const KM = 'សួស្តី អរគុណដែលបានមក';
let db, server, base, app, audioDir, failTranslate, translateCalls, tokenCalls;

// A fake translator that "translates" by tagging the text, and can be made to fail.
const translator = {
  async translate(text, src, dst) {
    translateCalls.push([text, src, dst]);
    if (failTranslate > 0) { failTranslate--; throw new Error('boom'); }
    return `${dst}:${text}`;
  },
};
const fakeFetch = async (url) => {
  if (String(url).includes('issueToken')) { tokenCalls++; return { ok: true, text: async () => 'tok-123' }; }
  throw new Error('unexpected fetch ' + url);
};
const transcribe = async (_cfg, file, locale) => {
  assert.ok(fs.existsSync(file));
  return [{ startMs: 0, endMs: 1500, text: locale === 'km-KH' ? KM : 'Hello everyone' }, { startMs: 2000, endMs: 3000, text: 'Hello everyone' }];
};

const call = async (method, p, body, { raw = false, token = TOKEN } = {}) => {
  const res = await fetch(base + p, {
    method,
    headers: { ...(raw ? { 'content-type': 'application/octet-stream' } : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  });
  const buf = Buffer.from(await res.arrayBuffer());
  const type = res.headers.get('content-type') || '';
  return { status: res.status, headers: res.headers, buf, body: type.includes('json') ? JSON.parse(buf.toString()) : null };
};

before(async () => {
  db = connect(':memory:');
  audioDir = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-test-'));
  const config = {
    tz: 'Asia/Phnom_Penh', appToken: TOKEN, ingestToken: '', corsOrigin: '', telegram: { mode: 'off' }, audioDir,
    azure: { speechKey: 'k', speechRegion: 'southeastasia', translatorKey: 'k', translatorRegion: 'southeastasia' }, translator: 'azure',
  };
  app = createApp({ repo: createRepo(db), config, meetingDeps: { translator, fetchImpl: fakeFetch, transcribe, sleep: async () => {} } });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); db.close(); fs.rmSync(audioDir, { recursive: true, force: true }); });

test('language is detected from the text, so English words are never labelled Khmer', () => {
  assert.equal(detectLang(KM), 'km');
  assert.equal(detectLang('test'), 'en');
  assert.equal(detectLang('hello សួស្តី'), 'km');
});

test('translator retries 3 times then gives up without throwing', async () => {
  let n = 0;
  const flaky = { translate: async () => { n++; throw new Error('x'); } };
  assert.deepEqual(await translateWithRetry(flaky, 'hi', 'en', 'km', { sleep: async () => {} }), { text: '', ok: false });
  assert.equal(n, 3);
  let m = 0;
  const once = { translate: async () => { if (m++ < 2) throw new Error('x'); return 'ok'; } };
  assert.deepEqual(await translateWithRetry(once, 'hi', 'en', 'km', { sleep: async () => {} }), { text: 'ok', ok: true });
  assert.deepEqual(await translateWithRetry(null, 'hi', 'en', 'km'), { text: '', ok: false });
});

test('Azure and Google translators send the right request and read the reply', async () => {
  let seen;
  const az = new AzureTranslator({ key: 'K', region: 'R', fetchImpl: async (u, i) => { seen = [u, i]; return { ok: true, json: async () => [{ translations: [{ text: 'Hello' }] }] }; } });
  assert.equal(await az.translate(KM, 'km', 'en'), 'Hello');
  assert.match(seen[0], /from=km&to=en/);
  assert.equal(seen[1].headers['ocp-apim-subscription-key'], 'K');
  assert.deepEqual(JSON.parse(seen[1].body), [{ Text: KM }]);
  const g = new GoogleTranslator({ key: 'G', fetchImpl: async (u, i) => { seen = [u, i]; return { ok: true, json: async () => ({ data: { translations: [{ translatedText: 'សួស្តី' }] } }) }; } });
  assert.equal(await g.translate('Hello', 'en', 'km'), 'សួស្តី');
  assert.equal(JSON.parse(seen[1].body).target, 'km');
  await assert.rejects(new AzureTranslator({ key: 'K', region: 'R', fetchImpl: async () => ({ ok: false, status: 401 }) }).translate('a', 'en', 'km'));
});

test('meetings API needs the access code', async () => {
  assert.equal((await call('GET', '/api/meetings', undefined, { token: null })).status, 401);
  assert.equal((await call('GET', '/api/speech/token', undefined, { token: 'bad' })).status, 401);
});

test('speech token comes from the server; the key is never returned', async () => {
  tokenCalls = 0;
  const r = await call('GET', '/api/speech/token');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { token: 'tok-123', region: 'southeastasia' });
  assert.equal(tokenCalls, 1);
});

test('create, rename, list and delete a meeting (audio folder goes too)', async () => {
  const c = await call('POST', '/api/meetings', { title: 'Weekly sync' });
  assert.equal(c.status, 201);
  const id = c.body.id;
  assert.equal((await call('PATCH', `/api/meetings/${id}`, { title: '  ' })).status, 400);
  assert.equal((await call('PATCH', `/api/meetings/${id}`, { title: 'Renamed' })).body.title, 'Renamed');
  assert.ok((await call('GET', '/api/meetings')).body.some((m) => m.id === id));
  assert.equal((await call('GET', '/api/meetings/nope')).status, 404);
  const up = await call('POST', `/api/meetings/${id}/audio?ext=webm`, Buffer.from('fake-audio'), { raw: true });
  assert.equal(up.status, 201);
  assert.ok(fs.existsSync(path.join(audioDir, id, 'meeting.webm')));
  assert.equal((await call('DELETE', `/api/meetings/${id}`)).status, 204);
  assert.equal(fs.existsSync(path.join(audioDir, id)), false);
  assert.equal((await call('GET', `/api/meetings/${id}`)).status, 404);
});

test('segments: translated both ways, ordered by start time, Khmer survives the round trip', async () => {
  translateCalls = []; failTranslate = 0;
  const id = (await call('POST', '/api/meetings', { title: 'Khmer' })).body.id;
  const b = await call('POST', `/api/meetings/${id}/segments`, { sourceLang: 'en', text: 'Later phrase', startMs: 5000, endMs: 6000, speaker: 'Speaker 2' });
  const a = await call('POST', `/api/meetings/${id}/segments`, { sourceLang: 'km', text: KM, startMs: 1000, endMs: 2000 });
  assert.equal(a.status, 201);
  assert.deepEqual([a.body.textKm, a.body.textEn, a.body.translateOk], [KM, `en:${KM}`, true]);
  assert.deepEqual([b.body.textEn, b.body.textKm, b.body.speaker], ['Later phrase', 'km:Later phrase', 'Speaker 2']);
  const got = (await call('GET', `/api/meetings/${id}`)).body.segments;
  assert.deepEqual(got.map((s) => s.startMs), [1000, 5000]);
  assert.equal(got[0].textKm, KM);
  // language is detected when the client does not say
  assert.equal((await call('POST', `/api/meetings/${id}/segments`, { text: KM, startMs: 7000 })).body.sourceLang, 'km');
  assert.equal((await call('POST', `/api/meetings/${id}/segments`, { text: 'test', startMs: 8000 })).body.sourceLang, 'en');
  assert.equal((await call('POST', `/api/meetings/${id}/segments`, { text: '   ' })).status, 400);
  assert.equal((await call('POST', `/api/meetings/${id}/segments`, { text: 'x', startMs: -5 })).status, 400);
});

test('failed translation is saved with translateOk=false, and Retry fixes it', async () => {
  const id = (await call('POST', '/api/meetings', { title: 'Retry' })).body.id;
  failTranslate = 3;
  const s = (await call('POST', `/api/meetings/${id}/segments`, { sourceLang: 'en', text: 'Good morning', startMs: 0 })).body;
  assert.deepEqual([s.translateOk, s.textKm, s.textEn], [false, '', 'Good morning']);
  const r = await call('POST', `/api/segments/${s.id}/retry`);
  assert.deepEqual([r.body.translateOk, r.body.textKm], [true, 'km:Good morning']);
});

test('editing the spoken side re-translates; editing the translation does not', async () => {
  const id = (await call('POST', '/api/meetings', { title: 'Edit' })).body.id;
  failTranslate = 0;
  const s = (await call('POST', `/api/meetings/${id}/segments`, { sourceLang: 'km', text: KM, startMs: 0 })).body;
  translateCalls = [];
  const e1 = await call('PATCH', `/api/segments/${s.id}`, { textKm: 'ថ្មី' });
  assert.deepEqual([e1.body.textKm, e1.body.textEn], ['ថ្មី', 'en:ថ្មី']);
  assert.equal(translateCalls.length, 1);
  translateCalls = [];
  const e2 = await call('PATCH', `/api/segments/${s.id}`, { textEn: 'My own wording', speaker: 'Speaker 3' });
  assert.deepEqual([e2.body.textEn, e2.body.speaker, translateCalls.length], ['My own wording', 'Speaker 3', 0]);
  assert.equal((await call('PATCH', `/api/segments/${s.id}`, { textKm: '' })).status, 400);
  assert.equal((await call('PATCH', '/api/segments/nope', { speaker: 'x' })).status, 404);
});

test('uploaded audio is transcribed in the background and each phrase is translated', async () => {
  translateCalls = []; failTranslate = 0;
  const id = (await call('POST', '/api/meetings', { title: 'Upload' })).body.id;
  assert.equal((await call('POST', `/api/meetings/${id}/audio?ext=exe&transcribe=1`, Buffer.from('x'), { raw: true })).status, 400);
  assert.equal((await call('POST', `/api/meetings/${id}/audio?ext=mp3&transcribe=1&lang=km`, Buffer.alloc(0), { raw: true })).status, 400);
  const up = await call('POST', `/api/meetings/${id}/audio?ext=mp3&transcribe=1&lang=km`, Buffer.from('fake-mp3'), { raw: true });
  assert.equal(up.status, 202);
  assert.equal(up.body.jobStatus, 'processing');
  await app.locals.meetings.whenIdle();
  const m = (await call('GET', `/api/meetings/${id}`)).body;
  assert.equal(m.jobStatus, 'done');
  assert.deepEqual(m.segments.map((s) => s.sourceLang), ['km', 'en']);
  assert.equal(m.segments[0].textEn, `en:${KM}`);
});

test('a failed transcription is reported on the meeting', async () => {
  const bad = createApp({ repo: createRepo(db), config: { tz: 'UTC', appToken: '', telegram: { mode: 'off' }, audioDir, azure: { speechKey: 'k', speechRegion: 'r' } },
    meetingDeps: { translator, transcribe: async () => { throw new Error('ffmpeg could not read this file'); } } });
  const srv = await new Promise((r) => { const s = bad.listen(0, () => r(s)); });
  const b = `http://127.0.0.1:${srv.address().port}`;
  const m = await (await fetch(b + '/api/meetings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json();
  await fetch(`${b}/api/meetings/${m.id}/audio?ext=mp3&transcribe=1`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: Buffer.from('x') });
  await bad.locals.meetings.whenIdle();
  const after = await (await fetch(`${b}/api/meetings/${m.id}`)).json();
  assert.deepEqual([after.jobStatus, after.jobError], ['failed', 'ffmpeg could not read this file']);
  srv.close();
});

test('exports keep Khmer intact: txt, srt, and a real docx file', async () => {
  const id = (await call('POST', '/api/meetings', { title: 'Khmer export' })).body.id;
  failTranslate = 0;
  await call('POST', `/api/meetings/${id}/segments`, { sourceLang: 'km', text: KM, startMs: 61200, endMs: 64800, speaker: 'Speaker 2' });
  const txt = await call('GET', `/api/meetings/${id}/export?format=txt`);
  assert.match(txt.headers.get('content-type'), /text\/plain/);
  const t = txt.buf.toString('utf8');
  assert.ok(t.includes(`[00:01:01] Speaker 2\n${KM}\nen:${KM}`));
  const srt = (await call('GET', `/api/meetings/${id}/export?format=srt`)).buf.toString('utf8');
  assert.ok(srt.includes(`1\n00:01:01,200 --> 00:01:04,800\n${KM}\nen:${KM}`));
  const docx = await call('GET', `/api/meetings/${id}/export?format=docx`);
  assert.equal(docx.buf.subarray(0, 2).toString(), 'PK');
  // read word/document.xml back out of the zip to prove the file is valid and Khmer survived
  const b = docx.buf; let o = 0; let xml = '';
  while (b.readUInt32LE(o) === 0x04034b50) {
    const size = b.readUInt32LE(o + 18); const nl = b.readUInt16LE(o + 26); const name = b.subarray(o + 30, o + 30 + nl).toString();
    const data = b.subarray(o + 30 + nl, o + 30 + nl + size);
    if (name === 'word/document.xml') xml = zlib.inflateRawSync(data).toString('utf8');
    o += 30 + nl + size;
  }
  assert.ok(xml.includes(KM) && xml.includes('Noto Sans Khmer'));
  assert.equal((await call('GET', `/api/meetings/${id}/export?format=pdf`)).status, 400);
  assert.ok(toTxt({ title: 'T' }, []).startsWith('T'));
  assert.equal(toSrt([]), '');
});
