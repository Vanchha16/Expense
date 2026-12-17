import { useEffect, useState } from 'react';
import { AlertTriangle, ChevronRight, HandCoins, Pencil, Plus, Trash2, X } from 'lucide-react';
import { api } from './api.js';
import { fmt, longDate, parseYmd, CURS } from './lib.js';
import { PaybackQr } from './paybackQr.jsx';
import { DetailRow, LoadingState, Seg, Spinner, Switch, useAsync } from './components.jsx';

const DIR_OPTS = [{ value: 'lent', label: 'I lent', cls: 'i' }, { value: 'borrowed', label: 'I borrowed', cls: 'o' }];
const CUR_OPTS = [{ value: 'USD', label: 'USD $' }, { value: 'KHR', label: 'Riel ៛' }];
const shortDate = (s) => parseYmd(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const amountText = (a, cur) => (a == null || a === '' ? '' : cur === 'KHR' ? String(Math.round(a)) : String(a));
const parseAmount = (s) => Number(String(s).replace(/[,\s$៛]/g, ''));
const money = (o) => CURS.filter((c) => o[c]).map((c) => fmt(o[c], c));
const people = (ls) => { const n = new Set(ls.map((l) => l.person.toLowerCase())).size; return n === 1 ? '1 person' : `${n} people`; };
const tone = (l) => (l.dir === 'lent' ? 'in' : 'out'); // lent: money comes back to you

export function loanTotals(loans) {
  const t = { owedToMe: { USD: 0, KHR: 0 }, iOwe: { USD: 0, KHR: 0 } };
  for (const l of loans) if (!l.settled) t[l.dir === 'lent' ? 'owedToMe' : 'iOwe'][l.cur] += l.left;
  return t;
}

function dueText(l, today) {
  if (l.settled) return `Paid back${l.payments.length ? ' ' + shortDate(l.payments[l.payments.length - 1].date) : ''}`;
  if (l.overdueDays) return `${l.overdueDays} ${l.overdueDays === 1 ? 'day' : 'days'} late`;
  if (l.dueDate === today) return 'Due today';
  if (l.dueDate) return `Due ${shortDate(l.dueDate)}`;
  return `Since ${shortDate(l.date)}`;
}

const Avatar = ({ l, big }) => (
  <span className={`ico ${tone(l)} avatar ${big ? 'big' : ''}`} aria-hidden="true">{l.person.trim()[0]?.toUpperCase() || '?'}</span>
);

const Progress = ({ l }) => (
  <span className="loan-bar" aria-hidden="true"><i className={tone(l)} style={{ width: `${Math.min(100, (l.paid / l.amount) * 100)}%` }} /></span>
);

export function LoanRow({ l, today, onClick }) {
  const late = !l.settled && l.overdueDays > 0;
  return (
    <button type="button" className={`entry loan ${l.settled ? 'paused' : ''}`} onClick={() => onClick(l)}>
      <Avatar l={l} />
      <span className="mid">
        <span className="t">{l.person}</span>
        <span className="d">
          <span className={`src ${late ? 'late' : ''}`}>{late && <AlertTriangle size={11} aria-hidden="true" />}{dueText(l, today)}</span>
          <span className="dt">{l.dir === 'lent' ? 'Owes you' : 'You owe'}{l.note ? ` · ${l.note}` : ''}</span>
        </span>
        {!l.settled && l.paid > 0 && <Progress l={l} />}
      </span>
      <span className="a stack-a">
        <span className={`num ${tone(l)}`}>{fmt(l.settled ? l.amount : l.left, l.cur)}</span>
        {!l.settled && l.paid > 0 && <span className="muted small num">of {fmt(l.amount, l.cur)}</span>}
      </span>
    </button>
  );
}

/* ======================= Loans tab ======================= */
export function LoansScreen({ meta, version, onOpen, onAdd }) {
  const [loans, setLoans] = useState(null);
  const [view, setView] = useState('open');
  const [err, setErr] = useState('');
  useEffect(() => { api('GET', '/loans').then(setLoans).catch((e) => setErr(e.message)); }, [version]);
  if (!loans) return err ? <p className="err" role="alert">{err}</p> : <LoadingState label="Loading loans…" />;

  const open = loans.filter((l) => !l.settled), done = loans.filter((l) => l.settled);
  const t = loanTotals(loans);
  const list = view === 'open' ? open : done;
  const late = open.filter((l) => l.overdueDays > 0).length;

  return (
    <>
      <section className="card owed" aria-label="Totals">
        <div>
          <span className="muted small">Owed to you</span>
          {(money(t.owedToMe).length ? money(t.owedToMe) : [fmt(0, meta.settings.defaultCur)]).map((s) => <b key={s} className="num in">{s}</b>)}
          <span className="muted small">{people(open.filter((l) => l.dir === 'lent'))}</span>
        </div>
        <div>
          <span className="muted small">You owe</span>
          {(money(t.iOwe).length ? money(t.iOwe) : [fmt(0, meta.settings.defaultCur)]).map((s) => <b key={s} className="num out">{s}</b>)}
          <span className="muted small">{people(open.filter((l) => l.dir === 'borrowed'))}</span>
        </div>
      </section>
      {late > 0 && <p className="banner" role="status"><AlertTriangle size={18} aria-hidden="true" />{late} {late === 1 ? 'loan is' : 'loans are'} past the pay-back date</p>}

      <div style={{ marginTop: 16 }}>
        <Seg label="Show" value={view} onChange={setView} options={[{ value: 'open', label: 'Not paid back', count: open.length }, { value: 'done', label: 'Paid back', count: 0 }]} />
      </div>
      {list.length ? (
        <div className="list" style={{ marginTop: 12 }}>{list.map((l) => <LoanRow key={l.id} l={l} today={meta.today} onClick={onOpen} />)}</div>
      ) : (
        <div className="card empty" style={{ marginTop: 12 }}>
          <HandCoins size={28} aria-hidden="true" />
          {view === 'open'
            ? <><p>Lent someone money, or borrowed some? Note it here so nobody forgets.</p><button type="button" className="btn" onClick={onAdd}><Plus size={18} />Add a loan</button></>
            : <p>Loans that are fully paid back show up here.</p>}
        </div>
      )}
    </>
  );
}

/** Small card for the Home tab. Shows nothing when there are no open loans. */
export function LoansHomeCard({ version, onOpen }) {
  const [loans, setLoans] = useState([]);
  useEffect(() => { api('GET', '/loans').then(setLoans).catch(() => {}); }, [version]);
  const open = loans.filter((l) => !l.settled);
  if (!open.length) return null;
  const t = loanTotals(open), late = open.filter((l) => l.overdueDays > 0).length;
  const parts = [money(t.owedToMe).length && `Owed to you ${money(t.owedToMe).join(' + ')}`, money(t.iOwe).length && `You owe ${money(t.iOwe).join(' + ')}`].filter(Boolean);
  return (
    <button type="button" className="card loan-home" onClick={onOpen}>
      <span className="ico" aria-hidden="true"><HandCoins size={20} /></span>
      <span className="mid">
        <span className="t">Loans · {open.length} not paid back</span>
        <span className="d">{parts.join(' · ')}</span>
        {late > 0 && <span className="d late-t"><AlertTriangle size={12} aria-hidden="true" /> {late} past the pay-back date</span>}
      </span>
      <ChevronRight size={18} aria-hidden="true" />
    </button>
  );
}

/* ======================= Add / edit ======================= */
export function LoanForm({ initial, today, people, onSubmit }) {
  const isNew = !initial.id;
  const [v, setV] = useState({
    dir: initial.dir || 'lent', person: initial.person || '', amount: amountText(initial.amount, initial.cur), cur: initial.cur || 'USD',
    date: initial.date || today, dueDate: initial.dueDate || '', note: initial.note || '', logMoney: true,
  });
  const { busy, error, setError, run } = useAsync();
  const set = (k) => (val) => setV((o) => ({ ...o, [k]: val }));
  const submit = (ev) => {
    ev.preventDefault();
    const amount = parseAmount(v.amount);
    if (!v.person.trim()) { setError('Who is it? Type a name.'); return; }
    if (!v.amount || !Number.isFinite(amount) || amount <= 0) { setError('Please type an amount above 0.'); return; }
    run(() => onSubmit({ ...v, amount, person: v.person.trim(), note: v.note.trim(), dueDate: v.dueDate || null }));
  };
  const amt = Number.isFinite(parseAmount(v.amount)) && parseAmount(v.amount) > 0 ? fmt(parseAmount(v.amount), v.cur) : 'it';
  return (
    <form onSubmit={submit} noValidate>
      <Seg className="type" label="Lent or borrowed" value={v.dir} onChange={set('dir')} options={DIR_OPTS} />
      <label className="f" htmlFor="lperson">{v.dir === 'lent' ? 'Who borrowed from you?' : 'Who did you borrow from?'}</label>
      <input id="lperson" className="input" maxLength={60} autoComplete="off" list="people" placeholder="Name" value={v.person} onChange={(e) => set('person')(e.target.value)} />
      <datalist id="people">{people.map((p) => <option key={p} value={p} />)}</datalist>
      <label className="sr" htmlFor="lamt">Amount</label>
      <input id="lamt" className={`input amount num ${v.dir === 'lent' ? 'out' : 'in'}`} inputMode="decimal" autoComplete="off"
        placeholder={v.cur === 'USD' ? '$0.00' : '0 ៛'} value={v.amount} onChange={(e) => set('amount')(e.target.value)} />
      <div style={{ marginTop: 12 }}><Seg label="Currency" value={v.cur} onChange={set('cur')} options={CUR_OPTS} /></div>
      <div className="grid2">
        <div><label className="f" htmlFor="ldate">{v.dir === 'lent' ? 'Lent on' : 'Borrowed on'}</label><input id="ldate" type="date" className="input" value={v.date} onChange={(e) => set('date')(e.target.value)} /></div>
        <div><label className="f" htmlFor="ldue">Pay back by (optional)</label><input id="ldue" type="date" className="input" min={v.date} value={v.dueDate} onChange={(e) => set('dueDate')(e.target.value)} /></div>
      </div>
      <label className="f" htmlFor="lnote">Note</label>
      <input id="lnote" className="input" maxLength={140} autoComplete="off" placeholder="What for? Optional" value={v.note} onChange={(e) => set('note')(e.target.value)} />
      {isNew && (
        <Switch label={`Also log ${amt} as money ${v.dir === 'lent' ? 'out' : 'in'}`}
          hint="Keeps your daily totals right. Turn off if it's already logged, for example from a bank alert."
          checked={v.logMoney} onChange={set('logMoney')} />
      )}
      {!isNew && <p className="muted small" style={{ margin: '10px 0 0' }}>If this loan logged money in or out, that payment is updated too.</p>}
      <p className="err" role="alert">{error}</p>
      <div className="actions"><button className="btn" type="submit" disabled={busy}>{busy ? <><Spinner />Saving…</> : isNew ? 'Save loan' : 'Save changes'}</button></div>
    </form>
  );
}

/* ======================= One loan ======================= */
export function LoanDetail({ id, today, onEdit, onChanged, onDeleted, toast }) {
  const [l, setL] = useState(null);
  const [err, setErr] = useState('');
  const [pay, setPay] = useState({ amount: '', date: today, logMoney: true });
  const [sure, setSure] = useState(null); // id waiting for a second tap ('loan' or a payment id)
  const { busy, error, setError, run } = useAsync();
  useEffect(() => { api('GET', `/loans/${id}`).then(setL).catch((e) => setErr(e.message)); }, [id]);
  useEffect(() => { if (l && !l.settled) setPay((p) => ({ ...p, amount: amountText(l.left, l.cur) })); }, [l]);
  if (!l) return err ? <p className="err" role="alert">{err}</p> : <LoadingState label="Loading loan details…" />;

  const lent = l.dir === 'lent';
  const update = (next, msg) => { setL(next); setSure(null); onChanged(); if (msg) toast(msg); };
  const record = (ev) => {
    ev.preventDefault();
    const amount = parseAmount(pay.amount);
    if (!Number.isFinite(amount) || amount <= 0) { setError('Please type an amount above 0.'); return; }
    run(async () => {
      const next = await api('POST', `/loans/${l.id}/payments`, { ...pay, amount });
      update(next, next.settled ? `${l.person}: all paid back` : `Payback saved · ${fmt(next.left, l.cur)} left`);
    });
  };
  const delPayment = (p) => {
    if (sure !== p.id) { setSure(p.id); return; }
    run(async () => update(await api('DELETE', `/loans/${l.id}/payments/${p.id}`), 'Payback removed'));
  };
  const delLoan = () => {
    if (sure !== 'loan') { setSure('loan'); return; }
    run(async () => { await api('DELETE', `/loans/${l.id}`); onDeleted(); });
  };

  return (
    <>
      <div className="detail-head">
        <Avatar l={l} big />
        <div className={`detail-amt num ${tone(l)}`}>{fmt(l.settled ? l.amount : l.left, l.cur)}</div>
        <div className="muted">
          {l.settled ? (lent ? `${l.person} paid you back` : `You paid ${l.person} back`) : (lent ? `${l.person} owes you` : `You owe ${l.person}`)}
        </div>
        {l.paid > 0 && !l.settled && (
          <div className="loan-prog"><Progress l={l} /><span className="muted small">Paid back {fmt(l.paid, l.cur)} of {fmt(l.amount, l.cur)}</span></div>
        )}
      </div>
      <div className="dlist">
        <DetailRow label={lent ? 'You lent' : 'You borrowed'}>{fmt(l.amount, l.cur)}</DetailRow>
        <DetailRow label="On">{longDate(l.date)}</DetailRow>
        <DetailRow label="Pay back by">{l.dueDate ? <span className={l.overdueDays ? 'late-t' : ''}>{longDate(l.dueDate)}{l.overdueDays ? ` · ${l.overdueDays} ${l.overdueDays === 1 ? 'day' : 'days'} late` : ''}</span> : null}</DetailRow>
        <DetailRow label="Note">{l.note}</DetailRow>
        <DetailRow label="Logged as">{l.entryId ? (lent ? 'Money out' : 'Money in') : 'Not logged'}</DetailRow>
      </div>

      {l.payments.length > 0 && (
        <>
          <h3>Paybacks</h3>
          <div className="list">
            {l.payments.map((p) => (
              <div className="entry static pay" key={p.id}>
                <span className="mid">
                  <span className="t">{longDate(p.date)}</span>
                  <span className="d"><span className="dt">{p.note || (p.entryId ? `Logged as money ${lent ? 'in' : 'out'}` : 'Not logged as money')}</span></span>
                </span>
                <span className={`a num ${tone(l)}`}>{fmt(p.amount, l.cur)}</span>
                <button type="button" className={`icon-btn x ${sure === p.id ? 'sure' : ''}`} onClick={() => delPayment(p)} disabled={busy}
                  aria-label={sure === p.id ? 'Tap again to remove this payback' : `Remove payback of ${fmt(p.amount, l.cur)}`}>
                  {sure === p.id ? 'Remove?' : <X size={16} />}
                </button>
              </div>
            ))}
          </div>
        </>
      )}

      {!l.settled && lent && <PaybackQr loan={l} amount={pay.amount} setAmount={(a) => setPay((p) => ({ ...p, amount: a }))} />}

      {!l.settled && (
        <form onSubmit={record} noValidate className="card payback">
          <h3 style={{ marginTop: 0 }}>{lent ? `${l.person} paid you back` : `You paid ${l.person} back`}</h3>
          <div className="grid2">
            <div><label className="f" htmlFor="pamt" style={{ marginTop: 0 }}>Amount</label><input id="pamt" className="input num" inputMode="decimal" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} /></div>
            <div><label className="f" htmlFor="pdate" style={{ marginTop: 0 }}>Date</label><input id="pdate" type="date" className="input" value={pay.date} onChange={(e) => setPay({ ...pay, date: e.target.value })} /></div>
          </div>
          <div className="chips" style={{ marginTop: 8 }}>
            <button type="button" aria-pressed={parseAmount(pay.amount) === l.left} onClick={() => setPay({ ...pay, amount: amountText(l.left, l.cur) })}>All of it · {fmt(l.left, l.cur)}</button>
            {l.left / 2 >= (l.cur === 'KHR' ? 100 : 1) && <button type="button" onClick={() => setPay({ ...pay, amount: amountText(l.cur === 'KHR' ? Math.round(l.left / 2) : Math.round(l.left * 50) / 100, l.cur) })}>Half</button>}
          </div>
          <Switch label={`Log it as money ${lent ? 'in' : 'out'}`} checked={pay.logMoney} onChange={(x) => setPay({ ...pay, logMoney: x })} />
          <p className="err" role="alert">{error}</p>
          <button className="btn block" type="submit" disabled={busy}>{busy ? <><Spinner />Saving…</> : 'Save payback'}</button>
        </form>
      )}

      <div className="actions">
        <button type="button" className="btn ghost" onClick={() => onEdit(l)}><Pencil size={18} />Edit</button>
        <button type="button" className="btn danger" onClick={delLoan} disabled={busy} aria-label={sure === 'loan' ? 'Tap again to delete' : 'Delete loan'}>
          <Trash2 size={18} />{sure === 'loan' && 'Tap again to delete'}
        </button>
      </div>
      {sure === 'loan' && <p className="muted small" style={{ marginTop: 8 }}>Money in and out this loan logged is removed too.</p>}
    </>
  );
}
