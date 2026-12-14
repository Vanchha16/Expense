import { useEffect, useState } from 'react';
import { HandCoins, Landmark, MessageCircle, Pencil, Repeat, Trash2, User } from 'lucide-react';
import { api } from './api.js';
import { fmt, longDate, describeRepeat } from './lib.js';
import { CatIcon, DetailRow } from './components.jsx';

const CHANNEL = { telegram: 'forwarded on Telegram', sms: 'from SMS', paste: 'pasted in the app' };
const when = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : null);

/** Read-only view of one payment, with where it came from. */
export function EntryDetail({ entry, onEdit, onDelete, onOpenLoan }) {
  const [d, setD] = useState(null);
  useEffect(() => { api('GET', `/entries/${entry.id}`).then(setD).catch(() => setD({ entry })); }, [entry]);
  const e = d?.entry || entry;
  const sourceText = e.source === 'bank'
    ? <><Landmark size={14} aria-hidden="true" /> {e.bank || 'Bank'} alert{d?.alert ? ` · ${CHANNEL[d.alert.channel]}` : ''}</>
    : e.source === 'repeat'
      ? <><Repeat size={14} aria-hidden="true" /> Repeat payment{d?.repeat ? `: ${d.repeat.name}` : ''}</>
      : <><User size={14} aria-hidden="true" /> Added by you</>;
  return (
    <>
      <div className="detail-head">
        <CatIcon cat={e.cat} type={e.type} size={26} big />
        <div className={`detail-amt num ${e.type}`}>{e.type === 'in' ? '+' : '−'}{fmt(e.amount, e.cur)}</div>
        <div className="muted">{e.type === 'in' ? 'Money in' : 'Money out'} · {e.cat}</div>
      </div>
      <div className="dlist">
        <DetailRow label="Date">{longDate(e.date)}{e.time ? `, ${e.time}` : ''}</DetailRow>
        <DetailRow label="Note">{e.note !== e.counterparty ? e.note : null}</DetailRow>
        <DetailRow label={e.type === 'in' ? 'From' : 'Paid to'}>{e.counterparty}</DetailRow>
        <DetailRow label="Source"><span className="inline-ico">{sourceText}</span></DetailRow>
        {d?.loan && (
          <DetailRow label="Loan">
            <button type="button" className="link inline-ico" onClick={() => onOpenLoan(d.loan)}>
              <HandCoins size={14} aria-hidden="true" />{d.loan.dir === 'lent' ? `Lent to ${d.loan.person}` : `Borrowed from ${d.loan.person}`}
            </button>
          </DetailRow>
        )}
        {d?.repeat && <DetailRow label="Schedule">{describeRepeat(d.repeat)}{d.repeat.active ? '' : ' (paused)'}</DetailRow>}
        <DetailRow label="Transaction ID"><span className="code">{e.ref}</span></DetailRow>
        <DetailRow label="Currency">{e.cur === 'USD' ? 'US dollars' : 'Cambodian riel'}</DetailRow>
        <DetailRow label="Logged">{when(e.createdAt)}</DetailRow>
      </div>
      {d?.alert && (
        <>
          <h3 className="inline-ico"><MessageCircle size={14} aria-hidden="true" /> Original alert · received {when(d.alert.receivedAt)}</h3>
          <div className="raw">{d.alert.rawText}</div>
        </>
      )}
      <div className="actions">
        <button type="button" className="btn" onClick={onEdit}><Pencil size={18} />Edit</button>
        <button type="button" className="btn danger" onClick={onDelete} aria-label="Delete"><Trash2 size={18} /></button>
      </div>
    </>
  );
}
