// Azure AI Speech: short-lived browser token (live recording) and fast transcription (uploaded files).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** 10-minute token for the browser SDK. The key itself never leaves the server. */
export async function issueSpeechToken({ key, region }, fetchImpl = fetch) {
  const res = await fetchImpl(`https://${region}.api.cognitive.microsoft.com/sts/v1.0/issueToken`, {
    method: 'POST', headers: { 'ocp-apim-subscription-key': key, 'content-length': '0' },
  });
  if (!res.ok) throw new Error(`Azure token request failed (${res.status})`);
  return { token: await res.text(), region };
}

/** Converts any audio/video file to 16 kHz mono WAV with ffmpeg. */
export function toWav(input, output) {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-y', '-i', input, '-vn', '-ar', '16000', '-ac', '1', '-f', 'wav', output], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err = (err + d).slice(-500); });
    p.on('error', (e) => reject(new Error(e.code === 'ENOENT' ? 'ffmpeg is not installed on the server' : e.message)));
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg could not read this file: ${err.trim().split('\n').pop()}`))));
  });
}

/** Azure fast transcription of one WAV file. Returns [{ startMs, endMs, text }]. */
export async function fastTranscribe({ key, region }, wavPath, locale, fetchImpl = fetch) {
  const form = new FormData();
  form.append('audio', new Blob([fs.readFileSync(wavPath)], { type: 'audio/wav' }), 'audio.wav');
  form.append('definition', JSON.stringify({ locales: [locale] }));
  const res = await fetchImpl(`https://${region}.api.cognitive.microsoft.com/speechtotext/transcriptions:transcribe?api-version=2024-11-15`, {
    method: 'POST', headers: { 'ocp-apim-subscription-key': key }, body: form,
  });
  if (!res.ok) throw new Error(`Azure transcription failed (${res.status})`);
  const data = await res.json();
  return (data.phrases || [])
    .map((p) => ({ startMs: p.offsetMilliseconds || 0, endMs: (p.offsetMilliseconds || 0) + (p.durationMilliseconds || 0), text: String(p.text || '').trim() }))
    .filter((p) => p.text);
}

/** Full pipeline for an uploaded file; uses a temp folder that is always cleaned up. */
export async function transcribeFile(cfg, audioPath, locale, { fetchImpl = fetch, convert = toWav } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meet-'));
  try {
    const wav = path.join(dir, 'audio.wav');
    await convert(audioPath, wav);
    return await fastTranscribe(cfg, wav, locale, fetchImpl);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
