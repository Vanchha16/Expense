// Meeting transcriber: record (or upload) a meeting and read it in Khmer and English side by side.
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, Download, Mic, Plus, RotateCcw, Square, Trash2, Upload } from 'lucide-react';
import { api, apiRaw } from './api.js';
import { LoadFailure, LoadingState } from './components.jsx';

const SPEAKERS = ['Speaker 1', 'Speaker 2', 'Speaker 3', 'Speaker 4', 'Speaker 5', 'Speaker 6'];
const pad = (n) => String(n).padStart(2, '0');
const clock = (ms) => { const s = Math.floor(ms / 1000); return `${pad(Math.floor(s / 60))}:${pad(s % 60)}`; };
// Any Khmer letter (U+1780 to U+17FF) means Khmer, otherwise English.
const detectLang = (t) => (/[\u1780-\u17FF]/.test(t) ? 'km' : 'en');
// ASCII-only file name (Khmer titles fall back to the date) so every browser and OS saves it.
const fileBase = (m) => m.title.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || `meeting-${m.startedAt.slice(0, 10)}`;
const when = (iso) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/* ---------------- list ---------------- */
export function MeetingsScreen({ toast }) {
  const [list, setList] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [openId, setOpenId] = useState(null);
  const [title, setTitle] = useState('');

  const load = useCallback(() => {
    setLoadError('');
    return api('GET', '/meetings').then(setList).catch((error) => setLoadError(error.message));
  }, []);
  useEffect(() => { if (!openId) load(); }, [openId, load]);

  const create = async (e) => {
    e.preventDefault();
    try { setOpenId((await api('POST', '/meetings', { title: title.trim() })).id); setTitle(''); } catch (err) { toast(err.message); }
  };

  if (openId) return <MeetingPage id={openId} toast={toast} onBack={() => setOpenId(null)} />;
  return (
    <>
      <form className="card" onSubmit={create}>
        <label className="f" htmlFor="mt-title">New meeting</label>
        <div className="mt-new">
          <input id="mt-title" className="input" placeholder="Title (optional)" maxLength={255} value={title} onChange={(e) => setTitle(e.target.value)} />
          <button className="btn" type="submit"><Plus size={18} /> Start</button>
        </div>
        <p className="muted small">Record a live meeting, or upload a recording. Every phrase shows in Khmer and English.</p>
      </form>
      {list === null ? (loadError ? <LoadFailure message={loadError} onRetry={load} /> : <LoadingState label="Loading meetings…" />) : (
        <div className="list" style={{ marginTop: 12 }}>
          {list.length === 0 && <p className="muted pad">No meetings yet.</p>}
          {list.map((m) => (
            <button key={m.id} type="button" className="mt-item" onClick={() => setOpenId(m.id)}>
              <span><strong className="km">{m.title}</strong><br /><span className="muted small">{when(m.startedAt)}</span></span>
              <span className="muted small">{m.jobStatus === 'processing' ? 'Transcribing…' : `${m.segmentCount} phrase${m.segmentCount === 1 ? '' : 's'}`}</span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}

/* ---------------- one meeting ---------------- */
function MeetingPage({ id, onBack, toast }) {
  const [meeting, setMeeting] = useState(null);
  const [segs, setSegs] = useState([]);
  const [recording, setRecording] = useState(false);
  const [starting, setStarting] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [hearing, setHearing] = useState('');
  const [speaker, setSpeaker] = useState(SPEAKERS[0]);
  const [uploadLang, setUploadLang] = useState('km');
  const [uploading, setUploading] = useState(false);
  const speakerRef = useRef(speaker);
  const fileInput = useRef(null);
  const rec = useRef(null); // everything that must be cleaned up on stop
  const bar = useRef(null); const peak = useRef(null); const status = useRef(null);
  speakerRef.current = speaker;

  const load = useCallback(async () => {
    try {
      const m = await api('GET', `/meetings/${id}`);
      setMeeting(m); setSegs(m.segments);
    } catch (e) { toast(e.message); }
  }, [id, toast]);
  useEffect(() => { load(); }, [load]);

  // Pick up phrases from another tab or a finished upload. Not needed while this tab is the one recording.
  useEffect(() => {
    if (recording) return undefined;
    const t = setInterval(load, meeting?.jobStatus === 'processing' ? 2000 : 5000);
    return () => clearInterval(t);
  }, [recording, load, meeting?.jobStatus]);

  useEffect(() => {
    if (!recording) return undefined;
    const t0 = Date.now();
    const t = setInterval(() => setElapsed(Date.now() - t0), 500);
    return () => clearInterval(t);
  }, [recording]);

  // Never leave the mic on if the page is closed mid-recording.
  useEffect(() => () => { rec.current?.cleanup(); }, []);

  async function start() {
    setStarting(true);
    const r = { chunks: [], queue: Promise.resolve(), timers: [], raf: 0, startedAt: Date.now() };
    r.cleanup = () => {
      cancelAnimationFrame(r.raf); r.timers.forEach(clearInterval);
      r.stream?.getTracks().forEach((t) => t.stop());
      r.ctx?.close().catch(() => {});
      r.recognizer?.close();
      rec.current = null;
    };
    try {
      r.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false } });
      const tok = await api('GET', '/speech/token');
      const sdk = await import('microsoft-cognitiveservices-speech-sdk');
      const cfg = sdk.SpeechConfig.fromAuthorizationToken(tok.token, tok.region);
      cfg.setProperty(sdk.PropertyId.SpeechServiceConnection_LanguageIdMode, 'Continuous'); // switch language mid-meeting
      const auto = sdk.AutoDetectSourceLanguageConfig.fromLanguages(['km-KH', 'en-US']);
      r.recognizer = sdk.SpeechRecognizer.FromConfig(cfg, auto, sdk.AudioConfig.fromDefaultMicrophoneInput());
      r.recognizer.recognizing = (_s, e) => setHearing(e.result.text);
      r.recognizer.recognized = (_s, e) => {
        setHearing('');
        const text = (e.result.text || '').trim();
        if (e.result.reason !== sdk.ResultReason.RecognizedSpeech || !text) return;
        const startMs = Math.round(e.result.offset / 10000);
        const endMs = startMs + Math.round(e.result.duration / 10000);
        const spk = speakerRef.current; // each new phrase takes the current speaker
        // Post one at a time so phrases are saved in order.
        r.queue = r.queue.then(() => api('POST', `/meetings/${id}/segments`, { sourceLang: detectLang(text), text, startMs, endMs, speaker: spk }))
          .then((s) => setSegs((cur) => [...cur.filter((x) => x.id !== s.id), s].sort((a, b) => a.startMs - b.startMs)))
          .catch((err) => toast(`A phrase was not saved: ${err.message}`));
      };
      r.recognizer.canceled = (_s, e) => { if (e.reason === sdk.CancellationReason.Error) toast(`Speech stopped: ${e.errorDetails}`); };

      // Level meter: mic level in dBFS, 0 is loudest and -60 is near silence.
      r.ctx = new AudioContext();
      const an = r.ctx.createAnalyser(); an.fftSize = 2048;
      r.ctx.createMediaStreamSource(r.stream).connect(an);
      const buf = new Float32Array(an.fftSize);
      let peakDb = -100; let peakAt = 0;
      const tick = () => {
        an.getFloatTimeDomainData(buf);
        let sum = 0; for (const v of buf) sum += v * v;
        const db = Math.max(-100, 20 * Math.log10(Math.sqrt(sum / buf.length) || 1e-10));
        const now = performance.now();
        if (db >= peakDb || now - peakAt > 1500) { peakDb = db; peakAt = now; } // hold the peak for 1.5 s
        const pct = (d) => Math.max(0, Math.min(100, ((d + 60) / 60) * 100));
        if (bar.current) bar.current.style.width = `${pct(db)}%`;
        if (peak.current) peak.current.style.left = `${pct(peakDb)}%`;
        if (status.current) {
          status.current.textContent = `${db > -100 ? Math.round(db) : '-∞'} dB · ${db > -45 ? 'Sound OK' : db > -60 ? 'Quiet, move closer' : 'No sound, check the mic'}`;
        }
        r.raf = requestAnimationFrame(tick);
      };
      tick();

      // Raw audio is kept alongside the transcript.
      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '';
      r.recorder = new MediaRecorder(r.stream, mime ? { mimeType: mime } : undefined);
      r.recorder.ondataavailable = (e) => { if (e.data.size) r.chunks.push(e.data); };
      r.recorder.start(1000);

      await new Promise((ok, no) => r.recognizer.startContinuousRecognitionAsync(ok, no));
      // The Azure token lives 10 minutes; refresh it every 9.
      r.timers.push(setInterval(() => {
        api('GET', '/speech/token').then((t) => { if (r.recognizer) r.recognizer.authorizationToken = t.token; }).catch((e) => toast(`Could not refresh speech access: ${e.message}`));
      }, 9 * 60 * 1000));
      rec.current = r; setElapsed(0); setRecording(true);
    } catch (e) {
      r.cleanup();
      toast(e.name === 'NotAllowedError' ? 'Microphone is blocked. Allow it in your browser settings.' : e.message || 'Could not start recording');
    } finally { setStarting(false); }
  }

  async function stop() {
    const r = rec.current;
    if (!r) return;
    setRecording(false); setHearing('');
    try {
      await new Promise((ok) => r.recognizer.stopContinuousRecognitionAsync(ok, ok));
      await r.queue; // let the last phrase finish saving
      await new Promise((ok) => { r.recorder.onstop = ok; r.recorder.state !== 'inactive' ? r.recorder.stop() : ok(); });
      const blob = new Blob(r.chunks, { type: 'audio/webm' });
      r.cleanup();
      if (blob.size) await apiRaw('POST', `/meetings/${id}/audio?ext=webm`, blob, { 'content-type': 'audio/webm' });
      else await api('PATCH', `/meetings/${id}`, { endedAt: new Date().toISOString() });
      toast('Meeting saved');
    } catch (e) { r.cleanup(); toast(e.message); }
    load();
  }

  async function upload(file) {
    if (!file) return;
    setUploading(true);
    try {
      const ext = (file.name.split('.').pop() || 'webm').toLowerCase();
      await apiRaw('POST', `/meetings/${id}/audio?ext=${encodeURIComponent(ext)}&transcribe=1&lang=${uploadLang}`, file, { 'content-type': 'application/octet-stream' });
      toast('Uploaded. Transcribing…');
    } catch (e) { toast(e.message); }
    setUploading(false); load();
  }

  async function download(format) {
    try {
      const res = await apiRaw('GET', `/meetings/${id}/export?format=${format}`);
      const url = URL.createObjectURL(await res.blob());
      const a = Object.assign(document.createElement('a'), { href: url, download: `${fileBase(meeting)}.${format}` });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch (e) { toast(e.message); }
  }

  const rename = async (t) => {
    t = t.trim();
    if (!t || t === meeting.title) return;
    try { setMeeting(await api('PATCH', `/meetings/${id}`, { title: t }).then((m) => ({ ...meeting, ...m }))); } catch (e) { toast(e.message); }
  };
  const remove = async () => {
    if (!confirm('Delete this meeting, its transcript and its audio?')) return;
    try { await api('DELETE', `/meetings/${id}`); onBack(); } catch (e) { toast(e.message); }
  };
  const patchSeg = async (seg, patch) => {
    try { const s = await api('PATCH', `/segments/${seg.id}`, patch); setSegs((cur) => cur.map((x) => (x.id === s.id ? s : x))); } catch (e) { toast(e.message); }
  };
  const retry = async (seg) => {
    try { const s = await api('POST', `/segments/${seg.id}/retry`); setSegs((cur) => cur.map((x) => (x.id === s.id ? s : x))); if (!s.translateOk) toast('Translation still failing. Try again later.'); } catch (e) { toast(e.message); }
  };

  if (!meeting) return <p className="muted">Loading…</p>;
  const processing = meeting.jobStatus === 'processing';
  return (
    <>
      <div className="row-between" style={{ marginBottom: 10 }}>
        <button type="button" className="btn ghost sm" onClick={onBack} disabled={recording}><ChevronLeft size={16} /> Meetings</button>
        <button type="button" className="icon-btn" aria-label="Delete meeting" onClick={remove} disabled={recording}><Trash2 size={18} /></button>
      </div>

      <div className="card">
        <input className="input mt-title km" aria-label="Meeting title" key={meeting.title} defaultValue={meeting.title} maxLength={255} onBlur={(e) => rename(e.target.value)} disabled={recording} />
        <p className="muted small">{when(meeting.startedAt)}</p>

        <div className="mt-bar">
          {recording
            ? <button type="button" className="btn danger-solid" onClick={stop}><Square size={18} /> Stop <span className="num">{clock(elapsed)}</span></button>
            : <button type="button" className="btn" onClick={start} disabled={starting || processing}><Mic size={18} /> {starting ? 'Starting…' : 'Record'}</button>}
          <select className="input mt-speaker" aria-label="Who is speaking" value={speaker} onChange={(e) => setSpeaker(e.target.value)}>
            {SPEAKERS.map((s) => <option key={s}>{s}</option>)}
          </select>
          {recording && <span className="rec-badge" role="status"><i /> Recording</span>}
        </div>
        {!recording && <p className="muted small">Tell everyone in the meeting before you press Record. Audio is sent to Azure for transcription.</p>}

        {recording && (
          <div className="mt-meter">
            <div className="meter" aria-hidden="true"><div ref={bar} className="meter-bar" /><div ref={peak} className="meter-peak" /><div className="meter-line" /></div>
            <p ref={status} className="muted small" role="status" aria-live="off">…</p>
          </div>
        )}
        {recording && <p className="hearing km" aria-live="polite">{hearing ? `Hearing now: ${hearing}` : ''}</p>}
      </div>

      {!recording && (
        <div className="card">
          <div className="row-between">
            <strong>Upload a recording</strong>
            <div className="seg mini" role="group" aria-label="Language of the recording">
              {[['km', 'ខ្មែរ'], ['en', 'EN']].map(([v, l]) => <button key={v} type="button" aria-pressed={uploadLang === v} onClick={() => setUploadLang(v)}>{l}</button>)}
            </div>
          </div>
          <button type="button" className="btn ghost block" style={{ marginTop: 10 }} disabled={uploading || processing} onClick={() => fileInput.current?.click()}>
            <Upload size={18} /> {uploading ? 'Uploading…' : processing ? 'Transcribing…' : 'Choose audio file'}
          </button>
          <input ref={fileInput} type="file" accept="audio/*,video/mp4,.webm,.mp3,.m4a,.wav" hidden onChange={(e) => { upload(e.target.files[0]); e.target.value = ''; }} />
          <p className="muted small">webm, mp3, m4a or wav, up to 200 MB. The recording is in one language, pick it above.</p>
          {meeting.jobStatus === 'failed' && <p className="err" role="alert">Transcription failed: {meeting.jobError}</p>}
        </div>
      )}

      <div className="mt-head" aria-hidden="true"><span>ខ្មែរ · Khmer</span><span>English</span></div>
      {segs.length === 0 && <p className="muted center-text">{processing ? 'Transcribing your recording…' : 'The transcript will appear here as people talk.'}</p>}
      <div className="mt-rows">
        {segs.map((s) => <SegmentRow key={s.id} seg={s} onSave={patchSeg} onRetry={retry} />)}
      </div>

      {segs.length > 0 && (
        <div className="mt-export">
          <span className="muted small"><Download size={14} /> Export</span>
          {['txt', 'docx', 'srt'].map((f) => <button key={f} type="button" className="btn ghost sm" onClick={() => download(f)}>{f.toUpperCase()}</button>)}
        </div>
      )}
    </>
  );
}

function SegmentRow({ seg, onSave, onRetry }) {
  return (
    <div className="mt-row">
      <div className="mt-meta">
        <span className="num muted small">{clock(seg.startMs)}</span>
        <select className="mt-spk" aria-label="Speaker" value={seg.speaker} onChange={(e) => onSave(seg, { speaker: e.target.value })}>
          {[...new Set([...SPEAKERS, seg.speaker])].map((s) => <option key={s}>{s}</option>)}
        </select>
      </div>
      <Cell seg={seg} lang="km" onSave={onSave} />
      <Cell seg={seg} lang="en" onSave={onSave} onRetry={onRetry} />
    </div>
  );
}

function Cell({ seg, lang, onSave, onRetry }) {
  const [editing, setEditing] = useState(false);
  const field = lang === 'km' ? 'textKm' : 'textEn';
  const text = seg[field];
  const said = seg.sourceLang === lang;
  const [draft, setDraft] = useState(text);
  const finish = (save) => {
    setEditing(false);
    if (save && draft.trim() && draft.trim() !== text) onSave(seg, { [field]: draft.trim() });
  };
  return (
    <div className={`mt-cell ${said ? 'said' : ''}`}>
      <span className="mt-tag">{said ? 'Said' : 'Translated'}</span>
      {editing ? (
        <textarea className={`input ${lang === 'km' ? 'km' : ''}`} autoFocus rows={3} value={draft} aria-label={lang === 'km' ? 'Khmer text' : 'English text'}
          onChange={(e) => setDraft(e.target.value)} onBlur={() => finish(true)}
          onKeyDown={(e) => { if (e.key === 'Escape') finish(false); if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) e.currentTarget.blur(); }} />
      ) : (
        <button type="button" className={`mt-text ${lang === 'km' ? 'km' : ''}`} onClick={() => { setDraft(text); setEditing(true); }}>
          {text || (!seg.translateOk ? <em className="muted">Not translated</em> : '')}
        </button>
      )}
      {!said && !seg.translateOk && onRetry && (
        <button type="button" className="btn ghost sm" onClick={() => onRetry(seg)}><RotateCcw size={14} /> Retry</button>
      )}
    </div>
  );
}
