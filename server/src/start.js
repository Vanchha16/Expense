// Docker entry point. A volume is often mounted owned by root (Railway does this), so when started
// as root: hand the data folder to the 'node' user (uid 1000), switch to that user, then start the app.
import fs from 'node:fs';
import path from 'node:path';

const UID = 1000, GID = 1000;
if (process.getuid?.() === 0) {
  const dir = path.dirname(path.resolve(process.env.DB_PATH || 'data/money.db'));
  fs.mkdirSync(dir, { recursive: true });
  const own = (p) => {
    fs.chownSync(p, UID, GID);
    if (fs.statSync(p).isDirectory()) for (const f of fs.readdirSync(p)) own(path.join(p, f));
  };
  own(dir);
  process.setgid(GID);
  process.setuid(UID);
}
await import('./index.js');
