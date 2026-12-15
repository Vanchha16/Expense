import { useEffect, useMemo, useRef, useState } from 'react';
import { Camera } from 'lucide-react';
import { Spinner } from './components.jsx';

const MAX_FILE_BYTES = 15 * 1024 * 1024;
const PHOTO_SIZE = 384;

async function preparePhoto(file) {
  if (file.type && !file.type.startsWith('image/')) throw new Error('Choose an image file.');
  if (file.size > MAX_FILE_BYTES) throw new Error('Choose an image smaller than 15 MB.');

  const url = URL.createObjectURL(file);
  const image = new Image();
  try {
    image.src = url;
    try { await image.decode(); } catch { throw new Error('This image could not be opened. Try a JPG or PNG.'); }
    const edge = Math.min(image.naturalWidth, image.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = Math.min(edge, PHOTO_SIZE);
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx || !edge) throw new Error('This image could not be prepared.');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, (image.naturalWidth - edge) / 2, (image.naturalHeight - edge) / 2,
      edge, edge, 0, 0, canvas.width, canvas.height);
    const photo = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
    if (!photo) throw new Error('This image could not be prepared.');
    return photo;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function useProfilePhoto(storage, userId) {
  const bucket = useMemo(() => storage.from('expense-profile-photos'), [storage]);
  const path = `${userId}/avatar.jpg`;
  const [photo, setPhoto] = useState(null);
  const [src, setSrc] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const current = useRef(null);

  useEffect(() => {
    const request = new AbortController();
    current.current = request;
    async function loadPhoto() {
      try {
        const { data, error } = await bucket.download(path, {}, { signal: request.signal, cache: 'no-store' });
        const missing = ['404', 'NoSuchKey', 'not_found'].includes(error?.statusCode) || error?.status === 404;
        if (error && !missing) throw error;
        if (!request.signal.aborted) setPhoto(data);
      } catch {
        if (!request.signal.aborted) setLoadError(true);
      } finally {
        if (!request.signal.aborted) setLoading(false);
      }
    }
    loadPhoto();
    return () => request.abort();
  }, [bucket, path, attempt]);

  useEffect(() => {
    if (!photo) { setSrc(''); return; }
    const url = URL.createObjectURL(photo);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [photo]);

  function retry() {
    setLoading(true);
    setLoadError(false);
    setAttempt((value) => value + 1);
  }

  async function save(file) {
    const request = current.current;
    setSaving(true);
    try {
      const photo = await preparePhoto(file);
      if (request.signal.aborted) return;
      const { error } = await bucket.upload(path, photo, { upsert: true, contentType: 'image/jpeg', cacheControl: '0' });
      if (error) throw new Error('Could not upload your photo. Try again.');
      if (!request.signal.aborted) {
        setPhoto(photo);
        setLoadError(false);
      }
    } finally {
      if (!request.signal.aborted) setSaving(false);
    }
  }

  return { src, loading, saving, loadError, retry, save };
}

export function ProfileAvatar({ src, username }) {
  return <span className="profile-avatar" aria-hidden="true">
    {src ? <img src={src} alt="" /> : [...username.trim()][0]?.toLocaleUpperCase() || '?'}
  </span>;
}

export function ProfileCard({ username, profile, toast }) {
  const input = useRef(null);
  const [error, setError] = useState('');

  async function changePhoto(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setError('');
    try {
      await profile.save(file);
      toast('Profile photo updated');
    } catch (problem) {
      setError(problem.message);
    }
  }

  return (
    <section className="card profile-card" aria-labelledby="profile-label">
      <div className="profile-info">
        <ProfileAvatar src={profile.src} username={username} />
        <div>
          <h2 id="profile-label">Your profile</h2>
          <span className="muted">{username}</span>
        </div>
      </div>
      <input type="file" accept="image/*" hidden ref={input} onChange={changePhoto} />
      <button type="button" className="btn ghost profile-upload" onClick={() => input.current.click()} disabled={profile.loading || profile.saving}>
        {profile.loading || profile.saving ? <Spinner /> : <Camera size={17} aria-hidden="true" />}
        <span aria-live="polite">{profile.loading ? 'Loading photo…' : profile.saving ? 'Uploading…' : profile.src ? 'Change photo' : 'Upload photo'}</span>
      </button>
      {profile.loadError && <div className="profile-error"><p role="alert">Could not load your photo.</p><button type="button" className="link" onClick={profile.retry} disabled={profile.saving}>Try again</button></div>}
      {error && <p className="profile-error" role="alert">{error}</p>}
    </section>
  );
}
