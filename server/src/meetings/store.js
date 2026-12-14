// SQLite access for meetings and segments (same node:sqlite database as the rest of the app).
import crypto from 'node:crypto';

export class MeetingError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const mapMeeting = (r) => r && ({
  id: r.id, title: r.title, startedAt: r.started_at, endedAt: r.ended_at, hasAudio: !!r.audio_path,
  jobStatus: r.job_status, jobError: r.job_error, createdAt: r.created_at,
});
const mapSegment = (r) => r && ({
  id: r.id, meetingId: r.meeting_id, startMs: r.start_ms, endMs: r.end_ms, speaker: r.speaker, sourceLang: r.source_lang,
  textKm: r.text_km, textEn: r.text_en, translateOk: !!r.translate_ok, createdAt: r.created_at, updatedAt: r.updated_at,
});

const bind = (p = []) => p.map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));

export function createMeetingStore(db) {
  const q = (sql, p) => db.prepare(sql).all(...bind(p));
  const one = (sql, p) => db.prepare(sql).get(...bind(p));
  const run = (sql, p) => db.prepare(sql).run(...bind(p)).changes;

  return {
    list: () => q('SELECT m.*, (SELECT COUNT(*) FROM segments s WHERE s.meeting_id = m.id) AS n FROM meetings m ORDER BY started_at DESC, created_at DESC')
      .map((r) => ({ ...mapMeeting(r), segmentCount: r.n })),
    get: (id) => mapMeeting(one('SELECT * FROM meetings WHERE id = ?', [id])),
    audioPath: (id) => one('SELECT audio_path FROM meetings WHERE id = ?', [id])?.audio_path || null,
    create(title) {
      const id = crypto.randomUUID();
      run('INSERT INTO meetings (id, title) VALUES (?, ?)', [id, title]);
      return this.get(id);
    },
    update(id, patch) {
      const sets = []; const vals = [];
      if (patch.title !== undefined) { sets.push('title = ?'); vals.push(patch.title); }
      if (patch.endedAt !== undefined) { sets.push('ended_at = ?'); vals.push(patch.endedAt); }
      if (patch.audioPath !== undefined) { sets.push('audio_path = ?'); vals.push(patch.audioPath); }
      if (patch.jobStatus !== undefined) { sets.push('job_status = ?'); vals.push(patch.jobStatus); }
      if (patch.jobError !== undefined) { sets.push('job_error = ?'); vals.push(patch.jobError); }
      if (sets.length) run(`UPDATE meetings SET ${sets.join(', ')} WHERE id = ?`, [...vals, id]);
      return this.get(id);
    },
    remove: (id) => run('DELETE FROM meetings WHERE id = ?', [id]) > 0,

    segments: (meetingId) => q('SELECT * FROM segments WHERE meeting_id = ? ORDER BY start_ms, created_at, id', [meetingId]).map(mapSegment),
    segment: (id) => mapSegment(one('SELECT * FROM segments WHERE id = ?', [id])),
    addSegment(meetingId, s) {
      const id = crypto.randomUUID();
      run(`INSERT INTO segments (id, meeting_id, start_ms, end_ms, speaker, source_lang, text_km, text_en, translate_ok)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, meetingId, s.startMs, s.endMs, s.speaker, s.sourceLang, s.textKm, s.textEn, s.translateOk]);
      return this.segment(id);
    },
    updateSegment(id, s) {
      run(`UPDATE segments SET speaker = ?, text_km = ?, text_en = ?, translate_ok = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`,
      [s.speaker, s.textKm, s.textEn, s.translateOk, id]);
      return this.segment(id);
    },
  };
}
