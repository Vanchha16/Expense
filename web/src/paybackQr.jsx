import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { QrCode } from 'lucide-react';
import { fmt } from './lib.js';
import { buildKhqr, parseKhqr } from './khqr.js';

const KEY = 'mt.khqrAccts';
const readAccts = () => { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; } };
const writeAccts = (v) => { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* ignore */ } };
const TTL = 10 * 60 * 1000;

/** A dynamic KHQR for what a borrower still owes you. Built on this device; nothing is sent or stored on the server. */
export function PaybackQr({ loan, amount, setAmount }) {
  const [open, setOpen] = useState(false);
  const [accts, setAccts] = useState(readAccts);
  const [paste, setPaste] = useState('');
  const [editing, setEditing] = useState(false);
  const [qr, setQr] = useState(null); // { img, expires }
  const [left, setLeft] = useState(0);
  const [err, setErr] = useState('');

  const mine = accts[loan.cur];
  const ready = !!mine && !editing;
  const num = Number(String(amount).replace(/[,\s$៛]/g, ''));
  const make = async () => {
    setErr('');
    try {
      const now = Date.now();
      const bill = `LN${loan.id.replace(/-/g, '').slice(0, 8)}${loan.payments.length}`;
      const text = buildKhqr({ acct: mine.acct, name: mine.name, city: mine.city, amount: num, cur: loan.cur, bill, now, ttlMs: TTL });
      setQr({ img: await QRCode.toDataURL(text, { margin: 1, width: 320, errorCorrectionLevel: 'M' }), expires: now + TTL });
    } catch (e) { setQr(null); setErr(e.message); }
  };
  useEffect(() => { if (open && ready) make(); }, [open, ready, num]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!qr) return undefined;
    const t = setInterval(() => setLeft(Math.max(0, qr.expires - Date.now())), 1000);
    setLeft(Math.max(0, qr.expires - Date.now()));
    return () => clearInterval(t);
  }, [qr]);

  const save = (e) => {
    e.preventDefault();
    try {
      const q = parseKhqr(paste);
      if (q.cur !== loan.cur) throw new Error(`That QR is for ${q.cur === 'KHR' ? 'riel' : 'USD'}. This loan is in ${loan.cur === 'KHR' ? 'riel' : 'USD'}, so scan your ${loan.cur === 'KHR' ? 'riel' : 'USD'} QR.`);
      const next = { ...accts, [q.cur]: { id: q.id, acct: q.acct, name: q.name, city: q.city } };
      writeAccts(next); setAccts(next); setPaste(''); setEditing(false); setErr('');
    } catch (x) { setErr(x.message); }
  };
  const mm = String(Math.floor(left / 60000)).padStart(2, '0'), ss = String(Math.floor((left % 60000) / 1000)).padStart(2, '0');

  if (!open) return <button type="button" className="btn block" onClick={() => setOpen(true)}><QrCode size={18} />Ask {loan.person} to pay back by QR</button>;
  return (
    <section className="card pbqr" aria-label="Payback QR">
      <h3 style={{ marginTop: 0 }}>Payback QR for {loan.person}</h3>
      {!ready ? (
        <form onSubmit={save} noValidate>
          <label className="f" htmlFor="bk-qr" style={{ marginTop: 0 }}>Your own {loan.cur === 'KHR' ? 'riel' : 'USD'} bank QR</label>
          <textarea id="bk-qr" className="input" rows={4} placeholder="Paste the text of your QR" autoCapitalize="none" spellCheck={false} value={paste} onChange={(e) => setPaste(e.target.value)} />
          <p className="muted small">Open your Wing, ABA or ACLEDA app, show your own receive QR, scan it with any QR scanner app, and paste the text here. I copy your account from it. It stays on this device.</p>
          <p className="err" role="alert">{err}</p>
          <button className="btn block" type="submit">Save and show QR</button>
        </form>
      ) : (
        <>
          <label className="f" htmlFor="pbq-amt" style={{ marginTop: 0 }}>Amount to ask for ({loan.cur})</label>
          <input id="pbq-amt" className="input num" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          <p className="err" role="alert">{err}</p>
          {qr && (
            <div className="pbqr-box">
              <img src={qr.img} width="240" height="240" alt={`KHQR to pay ${fmt(num, loan.cur)}`} />
              <b className="num">{fmt(num, loan.cur)}</b>
              <span className="muted small">{left > 0 ? `Valid for ${mm}:${ss}` : 'Expired'}</span>
              {left === 0 && <button type="button" className="btn" onClick={make}>New QR</button>}
            </div>
          )}
          <p className="muted small">{loan.person} scans this with any Bakong banking app. When your bank alert arrives, the app marks the payback automatically. If it doesn't, use "Save payback" below.</p>
          <button type="button" className="link" onClick={() => setEditing(true)}>Change account</button>
        </>
      )}
    </section>
  );
}
