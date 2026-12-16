import { useCallback, useEffect, useRef, useState } from 'react';
import { onBusy } from './api.js';
import {
  ArrowDownLeft, ArrowUpRight, ChevronLeft, ChevronRight, X, Utensils, Coffee, Car, Smartphone, Receipt, Home,
  ShoppingBag, HeartPulse, Users, ArrowLeftRight, Briefcase, Laptop, Store, Gift, RotateCcw, Circle, Landmark, Repeat, HandCoins,
} from 'lucide-react';
import { fmt, sums, CURS, dayName, monthName, shiftMonth, groupByDay, parseYmd } from './lib.js';
import wingLogo from './assets/banks/wing.webp';
import abaLogo from './assets/banks/aba.webp';
import acledaLogo from './assets/banks/acleda.webp';

const BANK_LOGOS = new Map([['wing', wingLogo], ['aba', abaLogo], ['acleda', acledaLogo]]);
const BANK_FILTERS = [['', 'All banks'], ['wing', 'Wing'], ['aba', 'ABA'], ['acleda', 'ACLEDA']];

export const bankKey = (bank) => bank?.trim().toLowerCase().replace(/ bank$/, '');

export function BankIcon({ bank, size = 16, fallback = <Landmark size={size} aria-hidden="true" /> }) {
  const logo = BANK_LOGOS.get(bankKey(bank));
  return logo ? <img className="bank-logo" src={logo} width={size} height={size} alt="" /> : fallback;
}

export function BankFilter({ value, onChange, disabled = false }) {
  return (
    <div className="chips bank-filter" role="group" aria-label="Bank filter">
      {BANK_FILTERS.map(([key, label]) => (
        <button key={key} type="button" aria-pressed={value === key} disabled={disabled} onClick={() => onChange(key)}>
          {key && <BankIcon bank={key} />}{label}
        </button>
      ))}
    </div>
  );
}

const CAT_ICONS = {
  Food: Utensils, Coffee, Transport: Car, 'Phone and internet': Smartphone, Bills: Receipt, Rent: Home,
  Shopping: ShoppingBag, Health: HeartPulse, Family: Users, Transfer: ArrowLeftRight, 'Own transfer': ArrowLeftRight, Salary: Briefcase,
  Freelance: Laptop, Sales: Store, Gift, Refund: RotateCcw, Loan: HandCoins,
};
// Each category keeps its own colour everywhere, so a row is recognisable before it is read.
export const CAT_COLORS = {
  Food: '#e8590c', Coffee: '#a0612d', Transport: '#1c7ed6', 'Phone and internet': '#0c8599', Bills: '#7048e8', Rent: '#4263eb',
  Shopping: '#d6336c', Health: '#e03131', Family: '#ae3ec9', Transfer: '#3b5bdb', 'Own transfer': '#64748b', Salary: '#2b8a3e',
  Freelance: '#1098ad', Sales: '#5c940d', Gift: '#c2255c', Refund: '#0ca678', Loan: '#6741d9',
};
export function CatIcon({ cat, type, size = 20, big = false }) {
  const I = CAT_ICONS[cat] || (type === 'in' ? ArrowDownLeft : type === 'out' ? ArrowUpRight : Circle);
  const color = CAT_COLORS[cat];
  return <span className={`ico ${type} ${big ? 'big' : ''}`} style={color ? { '--cat': color } : undefined} aria-hidden="true"><I size={size} strokeWidth={2.1} /></span>;
}

export const Amount = ({ e, className = '' }) => (
  <span className={`num ${e.type} ${className}`}>{e.type === 'in' ? '+' : '−'}{fmt(e.amount, e.cur)}</span>
);

export function Seg({ value, onChange, options, label, className = '' }) {
  const index = options.findIndex((o) => o.value === value);
  return (
    <div className={`seg ${className}`} role="group" aria-label={label} data-value={value}>
      {index >= 0 && <span className="seg-thumb" aria-hidden="true" style={{ '--i': index, '--n': options.length }} />}
      {options.map((o) => (
        <button key={o.value} type="button" className={o.cls} aria-pressed={value === o.value} onClick={() => onChange(o.value)}>
          {o.icon}{o.label}{o.count ? <span className="seg-count">{o.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** A thin bar at the top of the screen while the app is talking to the server. It waits a moment so quick requests never flash it. */
export function TopProgress() {
  const [state, setState] = useState('idle'); // idle | running | done
  useEffect(() => {
    let showTimer = null, doneTimer = null, shown = false;
    const off = onBusy((n) => {
      if (n > 0) {
        clearTimeout(doneTimer);
        if (!shown && showTimer === null) showTimer = setTimeout(() => { shown = true; showTimer = null; setState('running'); }, 160);
      } else {
        clearTimeout(showTimer); showTimer = null;
        if (shown) { shown = false; setState('done'); doneTimer = setTimeout(() => setState('idle'), 380); }
      }
    });
    return () => { off(); clearTimeout(showTimer); clearTimeout(doneTimer); };
  }, []);
  return state === 'idle' ? null : <div className={`top-progress ${state}`} aria-hidden="true"><i /></div>;
}

/** Counts a number up (or down) to its new value instead of jumping. */
export function CountUp({ value, format }) {
  const [shown, setShown] = useState(reducedMotion() ? value : 0);
  const from = useRef(shown);
  useEffect(() => {
    if (reducedMotion() || from.current === value) { from.current = value; setShown(value); return undefined; }
    const start = performance.now(), begin = from.current, span = Math.min(900, 350 + Math.abs(value - begin) * 2);
    let frame;
    const step = (now) => {
      const t = Math.min(1, (now - start) / span);
      const eased = 1 - (1 - t) ** 3;
      from.current = begin + (value - begin) * eased;
      setShown(from.current);
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [value]);
  return <>{format(shown === value ? value : shown)}</>;
}

export function Spinner() {
  return <span className="spinner" aria-hidden="true" />;
}

export function LoadingState({ label, layout = 'rows' }) {
  return (
    <div className={`loading-state loading-${layout}`} role="status">
      <span className="loading-label"><Spinner />{label}</span>
      <div className="skeleton-stack" aria-hidden="true">
        {layout !== 'rows' && <div className="skeleton-overview">
          <span className="skeleton sk-heading" />
          <span className="skeleton sk-total" />
          <div className="skeleton-pair"><span className="skeleton" /><span className="skeleton" /></div>
        </div>}
        <div className="skeleton-list">
          {[0, 1, 2].map((row) => <div className="skeleton-row" key={row}>
            <span className="skeleton sk-icon" />
            <span className="skeleton sk-text" />
            <span className="skeleton sk-amount" />
          </div>)}
        </div>
      </div>
    </div>
  );
}

export function LoadFailure({ message, onRetry }) {
  return (
    <div className="card load-failure">
      <p role="alert">{message}</p>
      <button type="button" className="btn ghost" onClick={onRetry}>Try again</button>
    </div>
  );
}

export function Sheet({ title, onClose, canClose = true, children }) {
  const ref = useRef(null);
  const closeAction = useRef({ onClose, canClose });
  const closeTimer = useRef(null);
  const [closing, setClosing] = useState(false);
  useEffect(() => { closeAction.current = { onClose, canClose }; }, [onClose, canClose]);
  const requestClose = useCallback(() => {
    if (!closeAction.current.canClose || closeTimer.current !== null) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      closeAction.current.onClose();
      return;
    }
    setClosing(true);
    closeTimer.current = window.setTimeout(() => closeAction.current.onClose(), 160);
  }, []);

  useEffect(() => {
    const prev = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    const dialog = ref.current;
    const onKey = (e) => {
      if (e.key === 'Escape') requestClose();
      if (e.key !== 'Tab') return;
      const targets = [...dialog.querySelectorAll('button, input, select, textarea, a[href], summary, [tabindex]')]
        .filter((item) => !item.disabled && item.tabIndex >= 0 && item.getClientRects().length);
      const index = targets.indexOf(document.activeElement);
      if (!targets.length || index < 0 || (e.shiftKey ? index === 0 : index === targets.length - 1)) {
        e.preventDefault();
        (targets[e.shiftKey ? targets.length - 1 : 0] || dialog).focus();
      }
    };
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    const firstControl = !window.matchMedia('(pointer: coarse)').matches && dialog.querySelector('input, select, textarea, button:not(.close)');
    (firstControl || dialog).focus({ preventScroll: true });
    return () => {
      document.removeEventListener('keydown', onKey);
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
      document.body.style.overflow = previousOverflow;
      prev?.focus?.({ preventScroll: true });
    };
  }, [requestClose]);
  return (
    <div className={`scrim${closing ? ' closing' : ''}`} onMouseDown={(e) => { if (e.target === e.currentTarget) requestClose(); }}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={ref}>
        <div className="grab" />
        <div className="sheet-h">
          <h2>{title}</h2>
          <button type="button" className="icon-btn close" onClick={requestClose} disabled={!canClose || closing} aria-label="Close"><X size={20} /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function MonthPicker({ month, setMonth, max }) {
  return (
    <div className="month-pick">
      <button type="button" className="icon-btn" aria-label="Previous month" onClick={() => setMonth(shiftMonth(month, -1))}><ChevronLeft size={20} /></button>
      <b aria-live="polite">{monthName(month)}</b>
      <button type="button" className="icon-btn" aria-label="Next month" disabled={month >= max} onClick={() => setMonth(shiftMonth(month, 1))}><ChevronRight size={20} /></button>
    </div>
  );
}

// One line for the title, one for the details: note or payee, time, and where it came from.
export function EntryRow({ e, onClick }) {
  const bits = [e.note && e.note !== e.cat ? e.note : e.counterparty, e.time].filter(Boolean);
  return (
    <button type="button" className="entry" onClick={() => onClick(e)}>
      <CatIcon cat={e.cat} type={e.type} />
      <span className="mid">
        <span className="t">{e.cat}</span>
        <span className="d">
          {e.source === 'bank' && <span className="src"><BankIcon bank={e.bank} />{e.bank || 'Bank'}</span>}
          {e.source === 'repeat' && <span className="src"><Repeat size={12} aria-hidden="true" />Repeat</span>}
          <span className="dt">{bits.join(' · ') || (e.source === 'manual' ? 'Added by you' : '')}</span>
        </span>
      </span>
      <Amount e={e} className="a" />
    </button>
  );
}

function InOut({ s }) {
  const parts = [];
  for (const c of CURS) {
    if (s[c].in) parts.push(<span key={c + 'i'} className="in">+{fmt(s[c].in, c)}</span>);
    if (s[c].out) parts.push(<span key={c + 'o'} className="out">−{fmt(s[c].out, c)}</span>);
  }
  return <span className="inout num">{parts}</span>;
}

export function DayList({ list, today, onOpen }) {
  return groupByDay(list).map(([d, rows]) => (
    <section className="day" key={d} aria-label={dayName(d, today)}>
      <div className="day-h">
        <b>{dayName(d, today)}{d === today || dayName(d, today) === 'Yesterday' ? <span className="muted"> · {parseYmd(d).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}</span> : null}</b>
        <InOut s={sums(rows)} />
      </div>
      <div className="list">{rows.map((e) => <EntryRow key={e.id} e={e} onClick={onOpen} />)}</div>
    </section>
  ));
}

// Money in or out by category: one series, sorted by size, each bar labelled with value, share and count.
export function CategoryBars({ list, type, rate }) {
  const groups = {};
  for (const e of list) {
    if (e.type !== type || e.cat === 'Own transfer') continue;
    const k = rate ? 'USD' : e.cur;
    const v = rate && e.cur === 'KHR' ? e.amount / rate : e.amount;
    const g = ((groups[k] ??= {})[e.cat] ??= { v: 0, n: 0 });
    g.v += v; g.n++;
  }
  return Object.keys(groups).sort().reverse().map((cur) => {
    const rows = Object.entries(groups[cur]).sort((a, b) => b[1].v - a[1].v);
    const max = rows[0][1].v, total = rows.reduce((a, r) => a + r[1].v, 0);
    return (
      <div className="card" key={type + cur}>
        <div className="card-h">
          <b>{type === 'out' ? 'Money out' : 'Money in'} by category</b>
          <span className="muted small">{rate ? 'all in USD' : cur === 'USD' ? 'USD' : 'riel'} · {fmt(total, cur)}</span>
        </div>
        <div className="bars">
          {rows.map(([cat, { v, n }]) => (
            <div className={`bar b-${type}`} key={cat}>
              <CatIcon cat={cat} type={type} size={16} />
              <div className="bar-body">
                <div className="bar-top">
                  <span className="bar-name">{cat}</span>
                  <b className="num">{fmt(v, cur)}</b>
                </div>
                <div className="track"><div className="fill" style={{ width: `${(v / max) * 100}%`, ...(CAT_COLORS[cat] ? { '--bar': CAT_COLORS[cat] } : {}) }} /></div>
                <div className="bar-sub muted small">{Math.round((v / total) * 100)}% · {n} {n === 1 ? 'payment' : 'payments'}</div>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  });
}

// Money out per day of the month. One series, so no legend; tap or hover a day to see its total.
export function DailyChart({ month, values, cur, today }) {
  const [sel, setSel] = useState(null);
  const [y, m] = month.split('-').map(Number);
  const days = new Date(y, m, 0).getDate();
  const max = Math.max(...values, 0);
  const H = 120;
  const active = sel ?? (month === today.slice(0, 7) ? Number(today.slice(8)) : null);
  return (
    <div className="chart">
      <div className="chart-read num" aria-live="polite">
        {active ? <><b>{fmt(values[active - 1] || 0, cur)}</b> <span className="muted small">out on {parseYmd(`${month}-${String(active).padStart(2, '0')}`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}</span></>
          : <span className="muted small">Tap a day to see its total</span>}
      </div>
      <div className="chart-plot" style={{ height: H }} onMouseLeave={() => setSel(null)}>
        <div className="chart-max muted small num">{fmt(max, cur)}</div>
        {Array.from({ length: days }, (_, i) => {
          const v = values[i] || 0;
          const isFuture = month === today.slice(0, 7) && i + 1 > Number(today.slice(8));
          return (
            <button key={i} type="button" className={`col ${active === i + 1 ? 'on' : ''}`} disabled={isFuture}
              aria-label={`${i + 1} ${monthName(month)}: ${fmt(v, cur)}`}
              onMouseEnter={() => setSel(i + 1)} onFocus={() => setSel(i + 1)} onClick={() => setSel(i + 1)}>
              <span className="colbar" style={{ height: max ? `${Math.max((v / max) * 100, v ? 3 : 0)}%` : 0 }} />
            </button>
          );
        })}
      </div>
      <div className="chart-x muted small num">{[1, 8, 15, 22, days].map((d) => <span key={d}>{d}</span>)}</div>
    </div>
  );
}

export function Toast({ toast, onUndo }) {
  if (!toast) return null;
  return (
    <div className={`toast ${toast.undo ? '' : 'solo'}`} role="status">
      <span>{toast.text}</span>
      {toast.undo && <button type="button" onClick={onUndo}>Undo</button>}
    </div>
  );
}

export function Switch({ label, hint, checked, onChange }) {
  return (
    <label className="switch">
      <span><span>{label}</span>{hint && <span className="muted small" style={{ display: 'block' }}>{hint}</span>}</span>
      <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

export const DetailRow = ({ label, children }) => (children == null || children === '' ? null : (
  <div className="drow"><span className="muted">{label}</span><span>{children}</span></div>
));

export function useAsync() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (fn) => {
    setBusy(true); setError('');
    try { return await fn(); } catch (e) { setError(e.message); return undefined; } finally { setBusy(false); }
  };
  return { busy, error, setError, run };
}
