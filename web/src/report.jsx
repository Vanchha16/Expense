import { useEffect, useState } from 'react';
import { ChevronDown, Moon, X } from 'lucide-react';
import { api } from './api.js';

const HIDE_KEY = 'mt.reportHidden';
const hourIn = (tz) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(new Date()));

/**
 * On Home in the morning: the report sent at midnight for the day that just ended.
 * Shown from the report time until noon, unless closed for that day.
 */
export function MorningReport({ meta, version }) {
  const [r, setR] = useState(null);
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(HIDE_KEY) || ''; } catch { return ''; } });
  const s = meta.settings;
  const show = s.summaryEnabled && s.summaryTime < '06:00' && hourIn(meta.tz) < 12;
  useEffect(() => { if (show) api('GET', '/summary').then(setR).catch(() => {}); }, [show, version]);
  if (!show || !r || r.date === meta.today || hidden === r.date) return null;

  const [title, ...body] = r.text.split('\n'); // the title line is shown in the header instead
  const day = title.split(' · ')[1] || r.date;
  const hide = () => { setHidden(r.date); try { localStorage.setItem(HIDE_KEY, r.date); } catch { /* ignore */ } };
  return (
    <section className="card report" aria-label="Yesterday's report">
      <div className="report-h">
        <span className="ico" aria-hidden="true"><Moon size={18} /></span>
        <button type="button" className="report-t" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span><b>Yesterday's report</b><span className="muted small block">{day} · sent at {s.summaryTime}{meta.telegram.chatSet ? ' to Telegram' : ''}</span></span>
          <ChevronDown size={18} className={open ? 'flip' : ''} aria-hidden="true" />
        </button>
        <button type="button" className="icon-btn x" aria-label="Hide until tomorrow" onClick={hide}><X size={16} /></button>
      </div>
      <div className={`report-clip${open ? ' open' : ''}`} aria-hidden={!open}>
        <div><pre className="report-body">{body.join('\n').trim()}</pre></div>
      </div>
    </section>
  );
}
