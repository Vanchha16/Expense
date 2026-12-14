// Meeting transcriber API. Mounted under /api by app.js, so it sits behind the same access code as everything else.
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createMeetingStore, MeetingError } from './store.js';
import { createTranslator, translateWithRetry, detectLang } from './translator.js';
import { issueSpeechToken, transcribeFile } from './speech.js';
import { EXPORTS } from './export.js';

export const AUDIO_LIMIT = '200mb';
const AUDIO_EXT = new Set(['webm', 'mp3', 'm4a', 'wav', 'mp4', 'ogg', 'aac', 'flac']);
const LOCALE = { km: 'km-KH', en: 'en-US' };
const other = (l) => (l === 'km' ? 'en' : 'km');
const text = (v, max, name) => {
  const s = String(v ?? '').trim();
  if (s.length > max) throw new MeetingError(`${name} is too long`);
  return s;
};
const ms = (v, name) => {
  const n = Math.round(Number(v ?? 0));
  if (!Number.isFinite(n) || n < 0 || n > 86_400_000) throw new MeetingError(`${name} must be milliseconds from the start`);
  return n;
};

export function createMeetings({ db, config, fetchImpl = fetch, translator = createTranslator(config, fetchImpl), sleep, transcribe = transcribeFile, now = Date.now }) {
  const store = createMeetingStore(db);
  const audioRoot = path.resolve(config.audioDir || 'data/audio');
  const folder = (id) => path.join(audioRoot, id);
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  const jobs = new Set();

  const meetingOr404 = (id) => {
    const m = store.get(id);
    if (!m) throw new MeetingError('Meeting not found', 404);
    return m;
  };
  const segmentOr404 = (id) => {
    const s = store.segment(id);
    if (!s) throw new MeetingError('Segment not found', 404);
    return s;
  };

  // Fills in the side that was not spoken. A failure is saved as translateOk=false so the page can offer Retry.
  async function translateSide({ sourceLang, textKm, textEn }) {
    const spoken = sourceLang === 'km' ? textKm : textEn;
    const r = await translateWithRetry(translator, spoken, sourceLang, other(sourceLang), { sleep });
    const out = sourceLang === 'km' ? { textKm, textEn: r.text } : { textKm: r.text, textEn };
    return { ...out, translateOk: r.ok };
  }

  async function addSegment(meetingId, input) {
    const t = text(input.text, 5000, 'text');
    if (!t) throw new MeetingError('text is required');
    const sourceLang = input.sourceLang === 'km' || input.sourceLang === 'en' ? input.sourceLang : detectLang(t);
    const startMs = ms(input.startMs, 'startMs');
    const endMs = Math.max(startMs, ms(input.endMs ?? startMs, 'endMs'));
    const base = { sourceLang, textKm: sourceLang === 'km' ? t : '', textEn: sourceLang === 'en' ? t : '' };
    const tr = await translateSide(base);
    return store.addSegment(meetingId, { startMs, endMs, speaker: text(input.speaker, 50, 'speaker') || 'Speaker 1', sourceLang, ...tr });
  }

  // Uploaded recording: convert, transcribe, then store and translate each phrase like a live one.
  function startJob(meetingId, audioFile, lang) {
    store.update(meetingId, { jobStatus: 'processing', jobError: null });
    const job = (async () => {
      try {
        const phrases = await transcribe({ key: config.azure.speechKey, region: config.azure.speechRegion }, audioFile, LOCALE[lang], { fetchImpl });
        for (const p of phrases) await addSegment(meetingId, { text: p.text, sourceLang: detectLang(p.text), startMs: p.startMs, endMs: p.endMs, speaker: 'Speaker 1' });
        store.update(meetingId, { jobStatus: 'done', endedAt: new Date(now()).toISOString() });
      } catch (e) {
        store.update(meetingId, { jobStatus: 'failed', jobError: String(e.message || e).slice(0, 300) });
      }
    })().finally(() => jobs.delete(job));
    jobs.add(job);
  }

  // Token rate limit: a meeting needs one every 9 minutes, so 20 a minute is generous.
  const hits = [];
  const tokenLimited = () => {
    const t = now();
    while (hits.length && hits[0] < t - 60_000) hits.shift();
    if (hits.length >= 20) return true;
    hits.push(t);
    return false;
  };

  const router = express.Router();

  router.get('/speech/token', wrap(async (req, res) => {
    if (!config.azure.speechKey) throw new MeetingError('Speech is not set up. Add AZURE_SPEECH_KEY and AZURE_SPEECH_REGION on the server.', 503);
    if (tokenLimited()) throw new MeetingError('Too many token requests. Try again in a minute.', 429);
    res.set('Cache-Control', 'no-store').json(await issueSpeechToken({ key: config.azure.speechKey, region: config.azure.speechRegion }, fetchImpl));
  }));

  router.get('/meetings', (req, res) => res.json(store.list()));
  router.post('/meetings', (req, res) => {
    const title = text(req.body?.title, 255, 'title') || `Meeting ${new Date(now()).toISOString().slice(0, 10)}`;
    res.status(201).json(store.create(title));
  });
  router.get('/meetings/:id', (req, res) => res.json({ ...meetingOr404(req.params.id), segments: store.segments(req.params.id) }));
  router.patch('/meetings/:id', (req, res) => {
    meetingOr404(req.params.id);
    const patch = {};
    if (req.body?.title !== undefined) {
      patch.title = text(req.body.title, 255, 'title');
      if (!patch.title) throw new MeetingError('title cannot be empty');
    }
    if (req.body?.endedAt !== undefined) {
      if (req.body.endedAt !== null && Number.isNaN(Date.parse(req.body.endedAt))) throw new MeetingError('endedAt must be a date');
      patch.endedAt = req.body.endedAt;
    }
    res.json(store.update(req.params.id, patch));
  });
  router.delete('/meetings/:id', (req, res) => {
    meetingOr404(req.params.id);
    store.remove(req.params.id);
    fs.rmSync(folder(req.params.id), { recursive: true, force: true });
    res.sendStatus(204);
  });

  router.post('/meetings/:id/segments', wrap(async (req, res) => {
    meetingOr404(req.params.id);
    res.status(201).json(await addSegment(req.params.id, req.body || {}));
  }));

  router.patch('/segments/:id', wrap(async (req, res) => {
    const seg = segmentOr404(req.params.id);
    const b = req.body || {};
    const next = { speaker: seg.speaker, textKm: seg.textKm, textEn: seg.textEn, translateOk: seg.translateOk };
    if (b.speaker !== undefined) next.speaker = text(b.speaker, 50, 'speaker') || seg.speaker;
    if (b.textKm !== undefined) next.textKm = text(b.textKm, 5000, 'textKm');
    if (b.textEn !== undefined) next.textEn = text(b.textEn, 5000, 'textEn');
    const spokenKey = seg.sourceLang === 'km' ? 'textKm' : 'textEn';
    if (!next[spokenKey]) throw new MeetingError('The spoken text cannot be empty');
    // Editing the spoken side re-translates the other side; editing the translation just saves it.
    if (next[spokenKey] !== seg[spokenKey]) Object.assign(next, await translateSide({ sourceLang: seg.sourceLang, textKm: next.textKm, textEn: next.textEn }));
    res.json(store.updateSegment(seg.id, next));
  }));

  router.post('/segments/:id/retry', wrap(async (req, res) => {
    const seg = segmentOr404(req.params.id);
    const tr = await translateSide(seg);
    res.json(store.updateSegment(seg.id, { speaker: seg.speaker, ...tr }));
  }));

  // Raw audio in the request body: the live recording on Stop, or a file to transcribe (?transcribe=1&lang=km|en).
  router.post('/meetings/:id/audio', express.raw({ type: () => true, limit: AUDIO_LIMIT }), wrap(async (req, res) => {
    const m = meetingOr404(req.params.id);
    const ext = String(req.query.ext || 'webm').toLowerCase();
    if (!AUDIO_EXT.has(ext)) throw new MeetingError('Unsupported audio type. Use webm, mp3, m4a or wav.');
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new MeetingError('No audio received');
    const wantJob = req.query.transcribe === '1';
    if (wantJob && !config.azure.speechKey) throw new MeetingError('Speech is not set up. Add AZURE_SPEECH_KEY on the server.', 503);
    if (m.jobStatus === 'processing') throw new MeetingError('This meeting is still being transcribed', 409);
    const lang = req.query.lang === 'en' ? 'en' : 'km';
    fs.mkdirSync(folder(m.id), { recursive: true });
    const file = path.join(folder(m.id), `meeting.${ext}`);
    fs.writeFileSync(file, req.body);
    store.update(m.id, { audioPath: path.relative(audioRoot, file) });
    if (!wantJob) {
      store.update(m.id, { endedAt: new Date(now()).toISOString() });
      return res.status(201).json(store.get(m.id));
    }
    startJob(m.id, file, lang);
    res.status(202).json(store.get(m.id));
  }));

  router.get('/meetings/:id/export', (req, res) => {
    const m = meetingOr404(req.params.id);
    const fmt = EXPORTS[req.query.format];
    if (!fmt) throw new MeetingError('format must be txt, docx or srt');
    const slug = m.title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 60) || 'meeting';
    const ascii = slug.replace(/[^\x20-\x7e]/g, '') || 'meeting';
    res.set({
      'Content-Type': fmt.type,
      'Content-Disposition': `attachment; filename="${ascii}.${req.query.format}"; filename*=UTF-8''${encodeURIComponent(slug)}.${req.query.format}`,
      'Cache-Control': 'no-store',
    }).send(fmt.build(m, store.segments(m.id)));
  });

  // Local error handler so a MeetingError becomes a clean JSON reply.
  // eslint-disable-next-line no-unused-vars
  router.use((err, req, res, next) => {
    if (err instanceof MeetingError) return res.status(err.status).json({ error: err.message });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'The audio file is too large (200 MB max)' });
    next(err);
  });

  return { router, whenIdle: () => Promise.all([...jobs]) };
}
