import { useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, Repeat, Trash2 } from 'lucide-react';
import { BankIcon, Seg, Spinner, Switch, useAsync } from './components.jsx';

const TYPE_OPTS = [
  { value: 'out', label: 'Money out', cls: 'o', icon: <ArrowUpRight size={16} /> },
  { value: 'in', label: 'Money in', cls: 'i', icon: <ArrowDownLeft size={16} /> },
];
const CUR_OPTS = [{ value: 'USD', label: 'USD $' }, { value: 'KHR', label: 'Riel ៛' }];

const amountText = (a, cur) => (a == null || a === '' ? '' : cur === 'KHR' ? String(Math.round(a)) : String(a));
const parseAmount = (s) => Number(String(s).replace(/[,\s$៛]/g, ''));

function CategoryPicker({ type, value, onChange, categories, recent }) {
  const list = [...new Set([...(recent?.[type] || []).slice(0, 4), ...(categories?.[type] || [])])].slice(0, 12);
  return (
    <>
      <label className="f" htmlFor="cat">Category</label>
      <input id="cat" className="input" list="catlist" maxLength={40} autoComplete="off" value={value}
        onChange={(e) => onChange(e.target.value)} placeholder="Food, Transport, Salary…" />
      <datalist id="catlist">{[...new Set([...(categories?.out || []), ...(categories?.in || [])])].map((c) => <option key={c} value={c} />)}</datalist>
      <div className="chips scroll-x" style={{ marginTop: 8 }}>
        {list.map((c) => <button key={c} type="button" aria-pressed={c === value} onClick={() => onChange(c)}>{c}</button>)}
      </div>
    </>
  );
}

/** Add / edit an entry. Also used to finish a bank alert that needs review. */
export function EntryForm({ initial, categories, recent, onSubmit, onDelete, submitLabel = 'Save', today }) {
  const [v, setV] = useState({
    type: initial.type || 'out', cur: initial.cur || 'USD', amount: amountText(initial.amount, initial.cur),
    cat: initial.cat || '', note: initial.note || '', date: initial.date || today, time: initial.time || '',
  });
  const { busy, error, setError, run } = useAsync();
  const set = (k) => (val) => setV((o) => ({ ...o, [k]: val }));

  const submit = (ev) => {
    ev.preventDefault();
    const amount = parseAmount(v.amount);
    if (!v.amount || !Number.isFinite(amount) || amount <= 0) { setError('Please type an amount above 0.'); return; }
    run(() => onSubmit({ ...v, amount, cat: v.cat.trim() || 'Other', note: v.note.trim(), time: v.time || null }));
  };

  return (
    <form onSubmit={submit} noValidate>
      {initial.source === 'bank' && (
        <p className="tag" style={{ fontSize: 12, padding: '4px 10px', marginTop: 0 }}>
          <BankIcon bank={initial.bank} /> From {initial.bank || 'a bank'} alert{initial.ref ? ` · Trx ${initial.ref}` : ''}
        </p>
      )}
      {initial.source === 'repeat' && <p className="tag" style={{ fontSize: 12, padding: '4px 10px', marginTop: 0 }}><Repeat size={12} /> Added by a repeat payment</p>}
      <Seg className="type" label="Money in or out" value={v.type} onChange={set('type')} options={TYPE_OPTS} />
      <label className="sr" htmlFor="amt">Amount</label>
      <input id="amt" className={`input amount num ${v.type}`} inputMode="decimal" autoComplete="off"
        placeholder={v.cur === 'USD' ? '$0.00' : '0 ៛'} value={v.amount} onChange={(e) => set('amount')(e.target.value)} />
      <div style={{ marginTop: 12 }}><Seg label="Currency" value={v.cur} onChange={set('cur')} options={CUR_OPTS} /></div>
      <CategoryPicker type={v.type} value={v.cat} onChange={set('cat')} categories={categories} recent={recent} />
      <label className="f" htmlFor="note">Note</label>
      <input id="note" className="input" maxLength={140} autoComplete="off" placeholder="Optional" value={v.note} onChange={(e) => set('note')(e.target.value)} />
      <div className="grid2">
        <div><label className="f" htmlFor="date">Date</label><input id="date" type="date" className="input" value={v.date} onChange={(e) => set('date')(e.target.value)} /></div>
        <div><label className="f" htmlFor="time">Time</label><input id="time" type="time" className="input" value={v.time} onChange={(e) => set('time')(e.target.value)} /></div>
      </div>
      <p className="err" role="alert">{error}</p>
      <div className="actions">
        <button className="btn" type="submit" disabled={busy}>{busy ? <><Spinner />Saving…</> : submitLabel}</button>
        {onDelete && <button className="btn danger" type="button" onClick={onDelete} aria-label="Delete"><Trash2 size={18} /></button>}
      </div>
    </form>
  );
}

const FREQ_OPTS = [['daily', 'Day'], ['weekly', 'Week'], ['monthly', 'Month'], ['yearly', 'Year']];

export function RepeatForm({ initial, categories, onSubmit, onDelete, today }) {
  const [sure, setSure] = useState(false); // delete asks for a second tap
  const [v, setV] = useState({
    name: initial.name || '', type: initial.type || 'out', cur: initial.cur || 'USD', amount: amountText(initial.amount, initial.cur),
    cat: initial.cat || '', note: initial.note || '', freq: initial.freq || 'monthly', every: initial.every || 1,
    startDate: initial.startDate || today, endDate: initial.endDate || '', active: initial.active ?? true,
  });
  const { busy, error, setError, run } = useAsync();
  const set = (k) => (val) => setV((o) => ({ ...o, [k]: val }));
  const submit = (ev) => {
    ev.preventDefault();
    const amount = parseAmount(v.amount);
    if (!v.name.trim()) { setError('Give it a name, like Rent or Phone top-up.'); return; }
    if (!Number.isFinite(amount) || amount <= 0) { setError('Please type an amount above 0.'); return; }
    run(() => onSubmit({ ...v, amount, every: Number(v.every) || 1, endDate: v.endDate || null, cat: v.cat.trim() || v.name.trim() }));
  };
  return (
    <form onSubmit={submit} noValidate>
      <Seg className="type" label="Money in or out" value={v.type} onChange={set('type')} options={TYPE_OPTS} />
      <label className="f" htmlFor="rname">Name</label>
      <input id="rname" className="input" maxLength={60} value={v.name} placeholder="Rent, Phone top-up, Salary…" onChange={(e) => set('name')(e.target.value)} />
      <div className="grid2">
        <div><label className="f" htmlFor="ramt">Amount</label><input id="ramt" className="input num" inputMode="decimal" value={v.amount} onChange={(e) => set('amount')(e.target.value)} placeholder={v.cur === 'USD' ? '0.00' : '0'} /></div>
        <div><label className="f">Currency</label><Seg label="Currency" value={v.cur} onChange={set('cur')} options={CUR_OPTS} /></div>
      </div>
      <CategoryPicker type={v.type} value={v.cat} onChange={set('cat')} categories={categories} />
      <label className="f">Repeats every</label>
      <div className="grid2" style={{ gridTemplateColumns: '84px 1fr' }}>
        <input aria-label="How many" className="input num" type="number" min="1" max="365" value={v.every} onChange={(e) => set('every')(e.target.value)} />
        <Seg label="Period" value={v.freq} onChange={set('freq')} options={FREQ_OPTS.map(([value, label]) => ({ value, label: Number(v.every) > 1 ? label + 's' : label }))} />
      </div>
      <div className="grid2">
        <div><label className="f" htmlFor="rstart">First payment</label><input id="rstart" type="date" className="input" value={v.startDate} onChange={(e) => set('startDate')(e.target.value)} /></div>
        <div><label className="f" htmlFor="rend">Last payment (optional)</label><input id="rend" type="date" className="input" value={v.endDate} onChange={(e) => set('endDate')(e.target.value)} /></div>
      </div>
      <p className="muted small" style={{ margin: '8px 0 0' }}>Added automatically on each date, starting from today. Earlier dates are not filled in.</p>
      <label className="f" htmlFor="rnote">Note</label>
      <input id="rnote" className="input" maxLength={140} value={v.note} placeholder="Optional" onChange={(e) => set('note')(e.target.value)} />
      {initial.id && <Switch label="Active" hint="Turn off to pause without deleting" checked={v.active} onChange={set('active')} />}
      <p className="err" role="alert">{error}</p>
      <div className="actions">
        <button className="btn" type="submit" disabled={busy}>{busy ? <><Spinner />Saving…</> : initial.id ? 'Save changes' : 'Add repeat payment'}</button>
        {onDelete && (
          <button className="btn danger" type="button" onClick={() => (sure ? onDelete() : setSure(true))} aria-label={sure ? 'Tap again to delete' : 'Delete'}>
            <Trash2 size={18} />{sure && 'Tap again to delete'}
          </button>
        )}
      </div>
      {sure && <p className="muted small" style={{ marginTop: 8 }}>Payments it already added are kept.</p>}
    </form>
  );
}
