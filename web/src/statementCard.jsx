import { useRef, useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, FileText, X } from 'lucide-react';
import { fmt } from './lib.js';
import { readStatementFile } from './statement.js';

/** Pick a bank statement PDF and see the balance. Read in the browser only: nothing is uploaded or saved. */
export function StatementBalance() {
  const input = useRef(null);
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [tab, setTab] = useState('out');

  const pick = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true); setErr('');
    try { setRes(await readStatementFile(file, (wrong) => window.prompt(wrong ? 'Wrong password. Try again:' : 'This PDF needs a password:'))); }
    catch (x) { setRes(null); setErr(x.message); }
    finally { setBusy(false); }
  };

  return (
    <section className="card stmt" aria-labelledby="stmt-l">
      <div className="row-between">
        <span className="muted small" id="stmt-l">Balance from a statement</span>
        {res && <button type="button" className="icon-btn" aria-label="Clear" onClick={() => setRes(null)}><X size={18} /></button>}
      </div>
      {res ? (
        <>
          <div className={`num stmt-bal ${res.balance < 0 ? 'out' : ''}`}>{fmt(res.balance, res.cur)}</div>
          <p className="muted small">{res.bank}{res.account ? ` ${res.account}` : ''}{res.asOf ? ` · as of ${res.asOf}` : ''}</p>
          {res.credit != null && res.debit != null && (
            <p className="muted small">In {fmt(res.credit, res.cur)} · Out {fmt(Math.abs(res.debit), res.cur)}</p>
          )}
          <Transactions res={res} tab={tab} setTab={setTab} />
        </>
      ) : <p className="muted small">Choose a PDF statement to see how much money you have. It's read on this device only and is not saved.</p>}
      <p className="err" role="alert">{err}</p>
      <input ref={input} type="file" accept="application/pdf,.pdf" hidden onChange={pick} />
      <button type="button" className="btn block" disabled={busy} onClick={() => input.current?.click()}>
        <FileText size={18} />{busy ? 'Reading…' : res ? 'Read another statement' : 'Choose statement PDF'}
      </button>
    </section>
  );
}

function Transactions({ res, tab, setTab }) {
  const all = res.transactions || [];
  const list = all.filter((t) => (tab === 'out' ? t.debit != null : t.credit != null));
  if (!all.length) return null;
  const total = list.reduce((a, t) => a + (tab === 'out' ? t.debit : t.credit), 0);
  return (
    <div className="stmt-tx">
      <div className="chips" role="group" aria-label="Show">
        <button type="button" aria-pressed={tab === 'out'} onClick={() => setTab('out')}>Money out</button>
        <button type="button" aria-pressed={tab === 'in'} onClick={() => setTab('in')}>Money in</button>
      </div>
      <p className="muted small">{list.length} {tab === 'out' ? 'payments' : 'deposits'} · {fmt(total, res.cur)}</p>
      <ul className="stmt-list">
        {[...list].reverse().map((t, i) => (
          <li key={t.ref + i}>
            <span className={`stmt-ic ${tab === 'out' ? 'out' : 'in'}`} aria-hidden="true">{tab === 'out' ? <ArrowUpRight size={16} /> : <ArrowDownLeft size={16} />}</span>
            <span className="stmt-mid"><b>{t.who}</b><span className="muted small">{t.kind} · {t.date.slice(0, 6)} {t.time}</span></span>
            <b className={`num ${tab === 'out' ? 'out' : 'in'}`}>{fmt(tab === 'out' ? t.debit : t.credit, res.cur)}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}
