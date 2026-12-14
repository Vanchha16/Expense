import { useRef, useState } from 'react';
import { Download, Upload } from 'lucide-react';
import { api, saveText } from './api.js';
import { Sheet, useAsync } from './components.jsx';

export function BackupControls({ meta, onRestored, toast }) {
  const input = useRef(null);
  const [file, setFile] = useState(null);
  const download = useAsync();
  const restore = useAsync();
  const canRestore = !meta.preview || meta.canRestoreBackup;

  const backUp = () => download.run(async () => {
    const backup = await api('GET', '/backup');
    const result = await saveText(`money-tracker-backup-${meta.today}.json`, JSON.stringify(backup), { json: true });
    toast(result === 'copied' ? 'Backup copied. Save it as a .json file.' : 'Backup downloaded');
  });

  const chooseFile = (event) => {
    const selected = event.target.files[0];
    event.target.value = '';
    if (!selected) return;
    restore.setError('');
    setFile(selected);
  };

  const restoreFile = () => restore.run(async () => {
    const text = await file.text();
    let backup;
    try { backup = JSON.parse(text); } catch { throw new Error('Choose a valid JSON backup file.'); }
    await api('POST', '/backup/restore', backup);
    setFile(null);
    onRestored(backup.settings);
    toast('Backup restored');
  });

  return (
    <>
      <h2>Backup and restore</h2>
      <div className="card">
        <p className="small muted" style={{ marginTop: 0 }}>
          {meta.preview ? 'Download a JSON backup, then open Settings in your server app to restore it.'
            : 'Download a JSON backup or restore a backup from this app or the preview.'}
        </p>
        <button type="button" className="btn block" disabled={download.busy} onClick={backUp}>
          <Download size={18} aria-hidden="true" />{download.busy ? 'Backing up…' : 'Back up'}
        </button>
        {canRestore && (
          <>
            <input ref={input} type="file" accept=".json,application/json" onChange={chooseFile} hidden />
            <button type="button" className="btn ghost block" style={{ marginTop: 8 }}
              disabled={download.busy || restore.busy} onClick={() => input.current?.click()}>
              <Upload size={18} aria-hidden="true" />Restore backup
            </button>
          </>
        )}
        {download.error && <p className="err" role="alert">{download.error}</p>}
      </div>
      {file && (
        <Sheet title="Restore backup" onClose={() => setFile(null)} canClose={!restore.busy}>
          <p className="small">{file.name}</p>
          <p>Restoring replaces the payments, bank alerts, repeat payments, loans, and app settings here with the data in this file.</p>
          {restore.error && <p className="err" role="alert">{restore.error}</p>}
          <div className="actions">
            <button type="button" className="btn ghost" disabled={restore.busy} onClick={() => setFile(null)}>Cancel</button>
            <button type="button" className="btn danger" disabled={restore.busy} onClick={restoreFile}>
              {restore.busy ? 'Restoring…' : 'Replace data'}
            </button>
          </div>
        </Sheet>
      )}
    </>
  );
}
