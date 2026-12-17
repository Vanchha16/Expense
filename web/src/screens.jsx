import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, ArrowDownLeft, ArrowUpRight, Bell, CalendarClock, ChevronRight, ClipboardPaste, Download, Inbox,
  HandCoins, LogOut, Plus, Repeat, Search, Send, Smartphone, TrendingDown, TrendingUp, Zap,
} from 'lucide-react';
import { api, saveText } from './api.js';
import { ChangePassword } from './account.jsx';
import { BackupControls } from './backup.jsx';
import { fmt, signed, sums, usedCurs, CURS, longDate, monthName, parseYmd, shiftMonth, toCsv, describeRepeat, dayName } from './lib.js';
import { LoansHomeCard } from './loans.jsx';
import { MorningReport } from './report.jsx';
import { StatementBalance } from './statementCard.jsx';
import { ProfileCard } from './profile.jsx';
import { Amount, BankFilter, BankIcon, CatIcon, CategoryBars, DailyChart, DayList, EntryRow, LoadFailure, LoadingState, MonthPicker, CountUp, Seg, Spinner, Switch, bankKey, useAsync } from './components.jsx';

const shortDate = (s) => parseYmd(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const curName = (c) => (c === 'USD' ? 'USD' : 'Riel');
const directionLabels = { in: 'Money in', out: 'Money out' };

/* ======================= Home ======================= */
export function HomeScreen({ meta, monthEntries, version, onOpen, goReview, goHistory, goRepeat, goLoans, onAdd, onAddLoan }) {
  const today = meta.today;
  const todayList = monthEntries.filter((e) => e.date === today);
  const s = sums(todayList), m = sums(monthEntries);
  const curs = usedCurs(s, meta.settings.defaultCur);
  const mCurs = usedCurs(m, meta.settings.defaultCur);
  const [upcoming, setUpcoming] = useState([]);
  useEffect(() => {
    api('GET', '/recurring').then((list) => setUpcoming(list.filter((r) => r.active && r.nextDate).slice(0, 3))).catch(() => {});
  }, [version]);

  return (
    <div className="dashboard">
      <div className="dashboard-overview">
        <section className="card today" aria-labelledby="today-l">
          <div className="row-between">
            <h2 id="today-l">Net today</h2>
            <span className="today-count">{todayList.length} {todayList.length === 1 ? 'payment' : 'payments'}</span>
          </div>
          <div className="today-net">
            {curs.map((c) => {
              const net = s[c].in - s[c].out;
              return <div key={c} className={`num ${net < 0 ? 'out' : net > 0 ? 'in' : ''}`}><CountUp value={net} format={(n) => signed(n, c)} /></div>;
            })}
          </div>
          <div className="split">
            <div className="today-in">
              <span className="split-l"><ArrowDownLeft size={14} className="in" aria-hidden="true" />Money in</span>
              {curs.map((c) => <b key={c} className="num"><CountUp value={s[c].in} format={(n) => fmt(n, c)} /></b>)}
            </div>
            <div className="today-out">
              <span className="split-l"><ArrowUpRight size={14} className="out" aria-hidden="true" />Money out</span>
              {curs.map((c) => <b key={c} className="num"><CountUp value={s[c].out} format={(n) => fmt(n, c)} /></b>)}
            </div>
          </div>
        </section>

        <nav className="quick" aria-label="Quick actions">
          <button type="button" style={{ '--q': 'var(--out)' }} onClick={() => onAdd('out')}><span className="q-ico"><ArrowUpRight size={20} aria-hidden="true" /></span>Money out</button>
          <button type="button" style={{ '--q': 'var(--in)' }} onClick={() => onAdd('in')}><span className="q-ico"><ArrowDownLeft size={20} aria-hidden="true" /></span>Money in</button>
          <button type="button" style={{ '--q': 'var(--plum)' }} onClick={onAddLoan}><span className="q-ico"><HandCoins size={20} aria-hidden="true" /></span>Loan</button>
          <button type="button" style={{ '--q': 'var(--warn)' }} onClick={goReview}><span className="q-ico"><Zap size={20} aria-hidden="true" /></span>Review
            {meta.pendingAlerts > 0 && <span className="badge" aria-label={`${meta.pendingAlerts} to review`}>{meta.pendingAlerts > 99 ? '99+' : meta.pendingAlerts}</span>}
          </button>
        </nav>

        {meta.pendingAlerts > 0 && (
          <button type="button" className="banner" onClick={goReview}>
            <AlertTriangle size={18} aria-hidden="true" />
            <span>{meta.pendingAlerts} bank {meta.pendingAlerts === 1 ? 'alert needs' : 'alerts need'} a quick check</span>
            <ChevronRight size={18} aria-hidden="true" />
          </button>
        )}

        <MorningReport meta={meta} version={version} />

      <StatementBalance />

        <div className="sec-h"><h2>{monthName(today.slice(0, 7)).split(' ')[0]} so far</h2></div>
        <div className="card tbl">
          <div className="tr th"><span /><span>In</span><span>Out</span><span>Net</span></div>
          {mCurs.map((c) => (
            <div className="tr num" key={c}>
              <span className="muted">{curName(c)}</span>
              <span>{fmt(m[c].in, c)}</span>
              <span>{fmt(m[c].out, c)}</span>
              <b className={m[c].in - m[c].out < 0 ? 'out' : 'in'}>{signed(m[c].in - m[c].out, c)}</b>
            </div>
          ))}
        </div>
      </div>

      <div className="dashboard-activity">
        <div className="sec-h"><h2>Recent payments</h2>{monthEntries.length > 0 && <button type="button" className="link" onClick={goHistory}>See all <ChevronRight size={15} aria-hidden="true" /></button>}</div>
        {monthEntries.length ? <DayList list={monthEntries.slice(0, 8)} today={today} onOpen={onOpen} /> : (
          <div className="card empty">
            <span className="empty-mark"><Inbox size={24} aria-hidden="true" /></span>
            <p>No payments this month yet.</p>
            <button type="button" className="btn" onClick={() => onAdd()}><Plus size={18} />Add a payment</button>
          </div>
        )}

        <LoansHomeCard version={version} onOpen={goLoans} />

        {upcoming.length > 0 && (
          <>
            <div className="sec-h"><h2>Coming up</h2><button type="button" className="link" onClick={goRepeat}>All repeats</button></div>
            <div className="list">
              {upcoming.map((r) => (
                <button type="button" className="entry" key={r.id} onClick={goRepeat}>
                  <CatIcon cat={r.cat} type={r.type} />
                  <span className="mid"><span className="t">{r.name}</span><span className="d"><span className="src"><Repeat size={12} />{dayName(r.nextDate, today) === 'Today' ? 'Today' : shortDate(r.nextDate)}</span><span className="dt">{describeRepeat(r)}</span></span></span>
                  <Amount e={r} className="a" />
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/* ======================= History ======================= */
const FILTERS = [['all', 'All'], ['out', 'Money out'], ['in', 'Money in'], ['bank', 'Bank alerts'], ['repeat', 'Repeat'], ['manual', 'Added by me']];

export function HistoryScreen({ meta, month, setMonth, entries, onOpen, loading, error, onRetry }) {
  const [q, setQ] = useState('');
  const [f, setF] = useState('all');
  const [bank, setBank] = useState('');
  const list = useMemo(() => {
    const ql = q.trim().toLowerCase();
    return entries.filter((e) => (f === 'all' || e.type === f || e.source === f)
      && (!bank || bankKey(e.bank) === bank)
      && (!ql || `${e.cat} ${e.note} ${e.counterparty || ''} ${e.amount} ${e.ref || ''}`.toLowerCase().includes(ql)));
  }, [entries, q, f, bank]);
  const s = sums(list);
  return (
    <>
      <MonthPicker month={month} setMonth={setMonth} max={meta.today.slice(0, 7)} />
      <div className="search">
        <Search size={18} className="muted" aria-hidden="true" />
        <input className="input" type="search" placeholder="Search category, note, payee or amount" aria-label="Search" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="chips scroll-x" role="group" aria-label="Filter">
        {FILTERS.map(([k, l]) => <button key={k} type="button" aria-pressed={f === k} onClick={() => setF(k)}>{l}</button>)}
      </div>
      <BankFilter value={bank} onChange={setBank} />
      {list.length > 0 && (
        <p className="result-line small num">
          <span className="muted">{list.length} {list.length === 1 ? 'payment' : 'payments'}</span>
          {CURS.filter((c) => s[c].n).map((c) => <span key={c}>{s[c].in ? <span className="in"> +{fmt(s[c].in, c)}</span> : null}{s[c].out ? <span className="out"> −{fmt(s[c].out, c)}</span> : null}</span>)}
        </p>
      )}
      {loading ? (error ? <LoadFailure message={error} onRetry={onRetry} /> : <LoadingState label="Loading payments…" />)
        : list.length ? <DayList list={list} today={meta.today} onOpen={onOpen} />
        : <p className="empty">{entries.length ? 'Nothing matches.' : `Nothing in ${monthName(month)}.`}</p>}
    </>
  );
}

/* ======================= Stats ======================= */
export function StatsScreen({ meta, month, setMonth, entries, loading, error, onRetry }) {
  const rate = meta.settings.rate;
  const [prev, setPrev] = useState(null);
  useEffect(() => { setPrev(null); api('GET', `/entries?month=${shiftMonth(month, -1)}`).then(setPrev).catch(() => setPrev([])); }, [month]);
  const s = sums(entries);
  const curs = CURS.filter((c) => s[c].n);
  const [chartCur, setChartCur] = useState(null);
  const outCurs = CURS.filter((c) => s[c].out);
  const cc = rate ? 'USD' : outCurs.includes(chartCur) ? chartCur : outCurs[0] || 'USD';

  const isCur = month === meta.today.slice(0, 7);
  const dayCount = isCur ? Number(meta.today.slice(8, 10)) : new Date(...month.split('-').map(Number), 0).getDate();
  const daily = useMemo(() => {
    const v = new Array(31).fill(0);
    for (const e of entries) {
      if (e.type !== 'out') continue;
      const amt = rate ? (e.cur === 'KHR' ? e.amount / rate : e.amount) : e.cur === cc ? e.amount : 0;
      const i = Number(e.date.slice(8)) - 1;
      v[i] = (v[i] || 0) + amt;
    }
    return v;
  }, [entries, rate, cc]);
  const toUsd = (e) => (e.cur === 'KHR' ? (rate ? e.amount / rate : 0) : e.amount);
  const biggest = [...entries].filter((e) => e.type === 'out' && e.cat !== 'Own transfer').sort((a, b) => (rate ? toUsd(b) - toUsd(a) : (b.cur === a.cur ? b.amount - a.amount : a.cur === 'USD' ? -1 : 1)))[0];
  const spendDays = new Set(entries.filter((e) => e.type === 'out' && e.cat !== 'Own transfer').map((e) => e.date)).size;

  // Compare spending with the same number of days last month when looking at the current month.
  const compare = useMemo(() => {
    if (!prev) return [];
    const cut = isCur ? meta.today.slice(8) : '31';
    const p = sums(prev.filter((e) => e.date.slice(8) <= cut));
    return (rate ? ['ALL'] : outCurs).map((c) => {
      const now = c === 'ALL' ? s.USD.out + s.KHR.out / rate : s[c].out;
      const before = c === 'ALL' ? p.USD.out + p.KHR.out / rate : p[c].out;
      return { c: c === 'ALL' ? 'USD' : c, now, before, pct: before ? Math.round(((now - before) / before) * 100) : null };
    });
  }, [prev, s, rate, outCurs, isCur, meta.today]);

  return (
    <>
      <MonthPicker month={month} setMonth={setMonth} max={meta.today.slice(0, 7)} />
      {loading ? (error ? <LoadFailure message={error} onRetry={onRetry} /> : <LoadingState label="Loading month totals…" layout="overview" />)
        : !entries.length ? <p className="empty">No payments in {monthName(month)}.</p> : (
        <>
          <div className="card tbl" style={{ marginTop: 14 }}>
            <div className="tr th"><span /><span>In</span><span>Out</span><span>Net</span></div>
            {curs.map((c) => (
              <div className="tr num" key={c}>
                <span className="muted">{curName(c)}</span><span>{fmt(s[c].in, c)}</span><span>{fmt(s[c].out, c)}</span>
                <b className={s[c].in - s[c].out < 0 ? 'out' : 'in'}>{signed(s[c].in - s[c].out, c)}</b>
              </div>
            ))}
            {rate > 0 && curs.length > 1 && (
              <div className="tr num total">
                <span className="muted">Total</span><span>{fmt(s.USD.in + s.KHR.in / rate, 'USD')}</span><span>{fmt(s.USD.out + s.KHR.out / rate, 'USD')}</span>
                <b>{signed(s.USD.in - s.USD.out + (s.KHR.in - s.KHR.out) / rate, 'USD')}</b>
              </div>
            )}
            {rate > 0 && curs.length > 1 && <p className="muted small" style={{ margin: '8px 0 0' }}>Total is everything in USD, at {rate.toLocaleString('en-US')} ៛ = $1</p>}
          </div>

          {compare.filter((x) => x.pct != null).map((x) => (
            <div className="compare" key={x.c}>
              {x.pct <= 0 ? <TrendingDown size={18} className="in" aria-hidden="true" /> : <TrendingUp size={18} className="out" aria-hidden="true" />}
              <span>
                Spent <b className="num">{fmt(x.now, x.c)}</b>{rate ? '' : ` in ${x.c === 'USD' ? 'USD' : 'riel'}`},{' '}
                {x.pct === 0 ? 'the same as' : <><b className={x.pct < 0 ? 'in' : 'out'}>{Math.abs(x.pct)}% {x.pct < 0 ? 'less' : 'more'}</b> than</>}{' '}
                {monthName(shiftMonth(month, -1)).split(' ')[0]}{isCur ? ' by this date' : ''} ({fmt(x.before, x.c)}).
              </span>
            </div>
          ))}

          {outCurs.length > 0 && (
            <>
              <div className="sec-h">
                <h2>Money out each day</h2>
                {!rate && outCurs.length > 1 && <Seg label="Currency" value={cc} onChange={setChartCur} className="mini" options={outCurs.map((c) => ({ value: c, label: c === 'USD' ? '$' : '៛' }))} />}
              </div>
              <div className="card"><DailyChart month={month} values={daily} cur={cc} today={meta.today} /></div>
            </>
          )}

          <div className="facts">
            <div className="fact"><span className="muted small">Payments</span><b className="num">{entries.length}</b><span className="muted small">{entries.filter((e) => e.source === 'bank').length} from bank alerts</span></div>
            <div className="fact"><span className="muted small">Days with spending</span><b className="num">{spendDays} <span className="muted small">of {dayCount}</span></b></div>
            {outCurs.map((c) => (
              <div className="fact" key={c}><span className="muted small">Average a day · {curName(c)}</span><b className="num">{fmt(s[c].out / dayCount, c)}</b></div>
            ))}
            {biggest && (
              <div className="fact"><span className="muted small">Biggest payment</span><b className="num out">{fmt(biggest.amount, biggest.cur)}</b><span className="muted small">{biggest.cat} · {shortDate(biggest.date)}</span></div>
            )}
          </div>

          {outCurs.length > 0 && <><h2>Where it went</h2><div className="stack"><CategoryBars list={entries} type="out" rate={rate} /></div></>}
          {entries.some((e) => e.type === 'in') && <><h2>Where it came from</h2><div className="stack"><CategoryBars list={entries} type="in" rate={rate} /></div></>}
        </>
      )}
    </>
  );
}

/* ======================= Automations ======================= */
export function AutoScreen({ meta, version, view, setView, onOpen, onReview, onEditRepeat, onChanged, toast }) {
  const [repeats, setRepeats] = useState([]);
  const [summary, setSummary] = useState(null);

  useEffect(() => {
    let on = true;
    Promise.all([api('GET', '/recurring'), api('GET', '/summary')])
      .then(([r, s]) => { if (on) { setRepeats(r); setSummary(s); } })
      .catch(() => {});
    return () => { on = false; };
  }, [version]);

  const saveSetting = (patch) => api('PUT', '/settings', patch).then(onChanged).catch((e) => toast(e.message));
  const active = repeats.filter((r) => r.active);
  return (
    <>
      <Seg label="Automation" value={view} onChange={setView} className="tabs" options={[
        { value: 'alerts', label: 'Bank alerts', count: meta.pendingAlerts },
        { value: 'repeat', label: 'Repeat', count: 0 },
        { value: 'summary', label: 'Summary', count: 0 },
      ]} />
      {view === 'alerts' && <AlertsView meta={meta} version={version} onOpen={onOpen} onReview={onReview} onChanged={onChanged} toast={toast} saveSetting={saveSetting} />}
      {view === 'repeat' && (
        <>
          <div className="sec-h">
            <p className="muted small" style={{ margin: 0 }}>{active.length} active · added on their dates by themselves</p>
            <button type="button" className="btn sm" onClick={() => onEditRepeat({})}><Plus size={16} />Add</button>
          </div>
          {repeats.length ? (
            <div className="list">
              {repeats.map((r) => (
                <button type="button" key={r.id} className={`entry ${r.active ? '' : 'paused'}`} onClick={() => onEditRepeat(r)}>
                  <CatIcon cat={r.cat} type={r.type} />
                  <span className="mid">
                    <span className="t">{r.name}</span>
                    <span className="d"><span className="dt">{describeRepeat(r)}</span></span>
                    <span className="d"><span className="src"><CalendarClock size={12} />{!r.active ? 'Paused' : r.nextDate ? `Next ${parseYmd(r.nextDate).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}` : 'Finished'}</span>{r.endDate && <span className="dt">until {shortDate(r.endDate)}</span>}</span>
                  </span>
                  <Amount e={r} className="a" />
                </button>
              ))}
            </div>
          ) : (
            <div className="card empty"><CalendarClock size={28} aria-hidden="true" /><p>Add things like rent, phone top-up or salary. They are logged on their dates by themselves.</p></div>
          )}
        </>
      )}
      {view === 'summary' && <SummaryView meta={meta} summary={summary} saveSetting={saveSetting} toast={toast} />}
    </>
  );
}

function AlertsView({ meta, version, onOpen, onReview, onChanged, toast, saveSetting }) {
  const [paste, setPaste] = useState('');
  const [bank, setBank] = useState('');
  const [page, setPage] = useState(1);
  const [review, setReview] = useState(null);
  const [logged, setLogged] = useState([]);
  const [reviewPending, setReviewPending] = useState(true);
  const [reviewError, setReviewError] = useState('');
  const [selection, setSelection] = useState(null);
  const [approvalAction, setApprovalAction] = useState(null);
  const req = useAsync();
  const approval = useAsync();
  const tg = meta.telegram;
  const pending = review?.alerts || [];
  const selected = selection?.snapshot === review?.snapshot ? selection?.ids || [] : [];

  useEffect(() => {
    let active = true;
    setReviewPending(true);
    setReviewError('');
    const bankQuery = bank ? `&bank=${bank}` : '';
    Promise.all([
      api('GET', `/alerts/review?page=${page}${bankQuery}`),
      api('GET', `/alerts?status=logged&limit=8${bankQuery}`),
    ]).then(([data, recent]) => {
      if (!active) return;
      if (bank && data.bank !== bank) throw new Error('Could not load alerts for the selected bank.');
      setReview(data);
      setLogged(recent.filter((a) => a.entry));
    }).catch((error) => {
      if (active) setReviewError(error.message);
    }).finally(() => {
      if (active) setReviewPending(false);
    });
    return () => { active = false; };
  }, [bank, page, version]);

  const changeBank = (next) => {
    if (next === bank) return;
    setBank(next);
    setPage(1);
    setSelection(null);
    setReview(null);
    setLogged([]);
    setReviewPending(true);
    setReviewError('');
    approval.setError('');
  };

  const toggle = (id) => setSelection((current) => {
    const ids = current?.snapshot === review.snapshot ? current.ids : [];
    return { snapshot: review.snapshot, ids: ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id] };
  });

  const approve = (all) => approval.run(async () => {
    setApprovalAction(all ? 'all' : 'selected');
    try {
      const choice = all ? { all: true } : { ids: selected };
      const result = await api('POST', '/alerts/approve', { ...choice, snapshot: review.snapshot, bank: review.bank });
      setSelection(null);
      setReview(null);
      const message = `Approved ${result.approved} transaction${result.approved === 1 ? '' : 's'}.`;
      toast(result.duplicates ? `${message} Skipped ${result.duplicates} already logged.` : message);
      onChanged();
    } catch (error) {
      if (error.status === 409) onChanged();
      throw error;
    }
  });

  const read = () => req.run(async () => {
    const r = await api('POST', '/alerts', { text: paste });
    setPaste('');
    toast(r.status === 'logged' ? `Logged ${r.entry.type === 'in' ? '+' : '−'}${fmt(r.entry.amount, r.entry.cur)} · ${r.entry.cat}`
      : r.status === 'duplicate' ? 'Already logged' : 'Could not read all of it. Check it under Needs a check.');
    onChanged();
  });
  return (
    <>
      <BankFilter value={bank} onChange={changeBank} disabled={approval.busy} />
      <h2>Needs a check</h2>
      {review?.readyCount > 0 && (
        <div className="review-actions" aria-busy={approval.busy}>
          <button type="button" className="btn sm" onClick={() => approve(false)} disabled={!selected.length || approval.busy || reviewPending || !!reviewError}>
            {approval.busy && approvalAction === 'selected' ? <><Spinner />Approving…</> : `Approve selected (${selected.length})`}
          </button>
          <button type="button" className="btn sm ghost" onClick={() => approve(true)} disabled={approval.busy || reviewPending || !!reviewError}>
            {approval.busy && approvalAction === 'all' ? <><Spinner />Approving…</> : `Approve all ready (${review.readyCount})`}
          </button>
          {selected.length > 0 && <button type="button" className="btn sm ghost" onClick={() => setSelection(null)} disabled={approval.busy}>Clear selection</button>}
        </div>
      )}
      {reviewError ? <LoadFailure message={reviewError} onRetry={onChanged} />
        : approval.error && <p className="err" role="alert">{approval.error}</p>}
      {pending.length ? (
        <div className="list" aria-busy={reviewPending}>
          {pending.map((a) => (
            <div className="review-row" key={a.id}>
              {a.canApprove ? <label className="review-checkbox">
                <input type="checkbox" checked={selected.includes(a.id)} onChange={() => toggle(a.id)} disabled={approval.busy}
                  aria-label={`Select ${a.parsed.bank || 'bank'} transaction, ${directionLabels[a.parsed.type]}, ${fmt(a.parsed.amount, a.parsed.cur)}, ${a.parsed.date}`} />
              </label> : <span aria-hidden="true" />}
              <button type="button" className="entry" onClick={() => onReview(a)} disabled={approval.busy}>
                <span className="ico warn" aria-hidden="true">
                  <BankIcon bank={a.parsed?.bank} size={36} fallback={<AlertTriangle size={20} />} />
                </span>
                <span className="mid">
                  <span className="t">{a.parsed?.amount ? fmt(a.parsed.amount, a.parsed.cur || 'USD') : 'Amount not found'}</span>
                  <span className="d">
                    <span className="src">{a.parsed?.bank || 'Alert'}</span>
                    {directionLabels[a.parsed?.type] && <span className={`src direction-${a.parsed.type}`}>{directionLabels[a.parsed.type]}</span>}
                    {a.canApprove ? <span className="dt">{shortDate(a.parsed.date)}</span> : <span className="dt">{a.reasons[0]}</span>}
                  </span>
                  {a.canApprove && a.parsed.counterparty && <span className="d"><span className="dt">{a.parsed.counterparty}</span></span>}
                </span>
                <ChevronRight size={18} className="muted" />
              </button>
            </div>
          ))}
        </div>
      ) : !reviewError && (review ? <p className="muted small" style={{ margin: '0 4px' }}>{bank ? 'No alerts from this bank need a check.' : 'All clear. Nothing waiting.'}</p> : <LoadingState label="Loading alerts…" />)}
      {review?.pages > 1 && (
        <div className="review-pages">
          <button type="button" className="btn sm ghost" onClick={() => setPage(review.page - 1)} disabled={review.page === 1 || approval.busy || reviewPending}>Previous</button>
          <span className="muted small" aria-live="polite">{reviewPending ? 'Loading page…' : `Page ${review.page} of ${review.pages}`}</span>
          <button type="button" className="btn sm ghost" onClick={() => setPage(review.page + 1)} disabled={review.page === review.pages || approval.busy || reviewPending}>Next</button>
        </div>
      )}

      <h2>Recently logged</h2>
      {logged.length ? (
        <div className="list">
          {logged.map((a) => <EntryRow key={a.id} e={a.entry} onClick={onOpen} />)}
        </div>
      ) : review && !reviewError && <p className="muted small" style={{ margin: '0 4px' }}>{bank ? 'No logged alerts from this bank yet.' : 'Nothing yet. Forward an alert to your bot or paste one below.'}</p>}

      <h2>Paste an alert</h2>
      <div className="card">
        <label className="sr" htmlFor="paste">Alert text</label>
        <textarea id="paste" className="input" value={paste} onChange={(e) => setPaste(e.target.value)} placeholder="$5.00 paid by … on Dec 13, 09:41 AM via ABA PAY … Trx. ID: …" />
        <p className="err" role="alert">{req.error}</p>
        <button type="button" className="btn ghost block" disabled={!paste.trim() || req.busy} onClick={read}><ClipboardPaste size={18} />Read and log</button>
      </div>

      <h2>Where alerts come from</h2>
      <div className="card">
        {meta.preview && <p className="note">This is the preview inside Claude, so alerts come in by pasting. Telegram and SMS forwarding work when the app runs on a server.</p>}
        <div className="status-line">
          <span className={`dot ${tg.chatSet && !tg.error ? 'ok' : tg.botSet ? 'warn' : 'off'}`} />
          <span className="grow"><b>Telegram bot</b>
            <span className="muted small block">
              {tg.chatSet ? (tg.error || 'Connected. Forward ABA or ACLEDA alerts to your bot.')
                : tg.botSet ? 'Send /start to your bot to get your chat id, then set TELEGRAM_CHAT_ID.' : 'Not set up yet. See the README.'}
            </span>
          </span>
        </div>
        <div className="status-line">
          <span className={`dot ${meta.ingest.tokenSet ? 'ok' : 'off'}`} />
          <span className="grow"><b>SMS forwarding</b>
            <span className="muted small block">
              {meta.ingest.tokenSet ? <>POST to <span className="code">{location.origin}/api/ingest</span> with header <span className="code">X-Ingest-Token</span></> : 'Optional. Set INGEST_TOKEN on the server to use it.'}
            </span>
          </span>
        </div>
        <Switch label="Accept iPhone Shortcut notifications" hint="Off: this server ignores everything the Shortcut sends. Turn it off for a phone you only test with" checked={meta.settings.shortcutEnabled !== false} onChange={(v) => saveSetting({ shortcutEnabled: v })} />
        {!meta.preview && <TelegramChats meta={meta} saveSetting={saveSetting} />}
        <Switch label="Log readable alerts straight away" hint="Off: every alert waits under Needs a check" checked={meta.settings.autoLogAlerts} onChange={(v) => saveSetting({ autoLogAlerts: v })} />
      </div>
    </>
  );
}

// Chats allowed to use the bot besides the one set on the server. Strangers who wrote to the bot show up to be allowed.
function TelegramChats({ meta, saveSetting }) {
  const [id, setId] = useState('');
  const chats = meta.settings.telegramChats || [];
  const waiting = (meta.settings.telegramRequests || []).filter((r) => !chats.includes(String(r.id)));
  const valid = /^-?\d{1,20}$/.test(id.trim());
  const add = (chat) => { saveSetting({ telegramChats: [...new Set([...chats, String(chat).trim()])] }); setId(''); };
  return (
    <div style={{ margin: '12px 0' }}>
      <b>Other Telegram accounts</b>
      <span className="muted small block">Let another person or phone use the bot. They message the bot once, then you allow them here. {meta.telegram.serverChats ? `Your own chat is set on the server.` : ''}</span>
      {waiting.map((r) => (
        <div className="status-line" key={r.id}>
          <span className="dot warn" />
          <span className="grow"><b>{r.name || 'Someone'}</b> wants to use the bot<span className="muted small block">Chat id {r.id}</span></span>
          <button type="button" className="btn sm" onClick={() => add(r.id)}>Allow</button>
        </div>
      ))}
      {chats.map((c) => (
        <div className="status-line" key={c}>
          <span className="dot ok" />
          <span className="grow">Chat id {c}</span>
          <button type="button" className="btn sm ghost" onClick={() => saveSetting({ telegramChats: chats.filter((x) => x !== c) })}>Remove</button>
        </div>
      ))}
      <div className="row" style={{ display: 'flex', gap: 8, marginTop: 8 }}>
        <input className="input" inputMode="numeric" value={id} onChange={(e) => setId(e.target.value)} placeholder="Chat id, like 123456789" aria-label="Telegram chat id" />
        <button type="button" className="btn sm" disabled={!valid} onClick={() => add(id)}>Add</button>
      </div>
      {waiting.length > 0 && <button type="button" className="btn sm ghost" style={{ marginTop: 8 }} onClick={() => saveSetting({ clearTelegramRequests: true })}>Ignore these requests</button>}
    </div>
  );
}

function SummaryView({ meta, summary, saveSetting, toast }) {
  const req = useAsync();
  const tg = meta.telegram;
  return (
    <>
      {meta.preview && <p className="note" style={{ marginTop: 14 }}>Preview: this is the message your Telegram bot will send each day. Sending needs the app running on a server.</p>}
      <div className="card" style={{ marginTop: 14 }}>
        <Switch label="Send me a daily summary" hint={tg.chatSet ? 'By your Telegram bot' : 'Needs the Telegram bot to be connected'} checked={meta.settings.summaryEnabled} onChange={(v) => saveSetting({ summaryEnabled: v })} />
        <div className="switch">
          <label htmlFor="stime">Time</label>
          <input id="stime" type="time" className="input" style={{ width: 150, flex: 'none' }} value={meta.settings.summaryTime} onChange={(e) => e.target.value && saveSetting({ summaryTime: e.target.value })} />
        </div>
        <p className="muted small" style={{ margin: '4px 0 0' }}>
          {meta.settings.summaryTime < '06:00'
            ? `Sent at ${meta.settings.summaryTime} with the whole day that just ended, ready when you wake up.`
            : `Sent at ${meta.settings.summaryTime} with that day so far.`}
          {' '}{meta.settings.lastSummaryDate ? `Last sent for ${longDate(meta.settings.lastSummaryDate)}.` : 'Not sent yet.'} Times are in {meta.tz}.
        </p>
        <div className="chips" style={{ marginTop: 10 }}>
          {[['00:00', 'Midnight'], ['07:00', 'Morning'], ['21:00', 'Evening']].map(([t, l]) => (
            <button key={t} type="button" aria-pressed={meta.settings.summaryTime === t} onClick={() => saveSetting({ summaryTime: t })}>{l} · {t}</button>
          ))}
        </div>
      </div>
      <h2>{!summary ? 'Report' : summary.date === meta.today ? 'Report for today so far' : `Report for ${longDate(summary.date)}`}</h2>
      <div className="tg-preview">
        <div className="tg-bubble"><Bell size={14} className="muted" aria-hidden="true" /><pre>{summary?.text || ''}</pre></div>
      </div>
      <p className="err" role="alert">{req.error}</p>
      <button type="button" className="btn ghost block" disabled={!tg.chatSet || req.busy}
        onClick={() => req.run(async () => { await api('POST', '/summary/send'); toast('Summary sent to Telegram'); })}><Send size={16} />Send it now</button>
    </>
  );
}

/* ======================= Settings ======================= */
export function SettingsScreen({ meta, month, onChanged, toast, signOut, account }) {
  const [rate, setRate] = useState(meta.settings.rate || '');
  const [range, setRange] = useState('month');
  const exportReq = useAsync();
  const save = (patch) => api('PUT', '/settings', patch).then(onChanged).catch((e) => toast(e.message));

  const doExport = () => exportReq.run(async () => {
    const list = await api('GET', range === 'month' ? `/entries?month=${month}` : '/entries');
    if (!list.length) { toast('Nothing to export yet'); return; }
    const how = await saveText(range === 'month' ? `money-in-out-${month}.csv` : 'money-in-out-all.csv', toCsv(list));
    toast(how === 'copied' ? `Copied ${list.length} entries. Paste into Excel or Google Sheets.` : `Exported ${list.length} entries`);
  });

  return (
    <>
      {account && <ProfileCard username={account.username} profile={account.profile} toast={toast} />}
      <h2>Currency</h2>
      <div className="card">
        <label className="f" htmlFor="rate" style={{ marginTop: 0 }}>Exchange rate (riel for $1)</label>
        <input id="rate" className="input num" inputMode="decimal" placeholder="e.g. 4100" value={rate}
          onChange={(e) => setRate(e.target.value)} onBlur={() => save({ rate: rate || 0 })} />
        <p className="muted small" style={{ margin: '6px 0 0' }}>Leave empty to keep USD and riel apart. With a rate, totals and charts also combine them in USD.</p>
        <label className="f">Default for new payments</label>
        <Seg label="Default currency" value={meta.settings.defaultCur} onChange={(c) => save({ defaultCur: c })} options={[{ value: 'USD', label: 'USD $' }, { value: 'KHR', label: 'Riel ៛' }]} />
      </div>

      <h2>Export</h2>
      <div className="card">
        <Seg label="What to export" value={range} onChange={setRange} options={[{ value: 'month', label: monthName(month) }, { value: 'all', label: 'Everything' }]} />
        <p className="err" role="alert">{exportReq.error}</p>
        <button type="button" className="btn block" onClick={doExport} disabled={exportReq.busy}><Download size={18} />{meta.preview ? 'Save CSV' : 'Download CSV'}</button>
        <p className="muted small" style={{ margin: '8px 0 0' }}>Includes time, source, bank and transaction ID. Opens in Excel or Google Sheets.</p>
      </div>

      <BackupControls meta={meta} toast={toast} onRestored={(settings) => {
        setRate(settings.rate || '');
        onChanged();
      }} />

      <h2>{meta.preview ? 'About this preview' : account ? 'Account' : 'This device'}</h2>
      {meta.preview ? (
        <div className="card">
          <p className="small" style={{ margin: 0 }}>
            {meta.storage === 'account' ? 'Your payments are saved privately to your Claude account, so they show on any device where you open this page.'
              : 'Your payments are saved in this browser only.'}
          </p>
          <p className="muted small" style={{ margin: '8px 0 0' }}>Telegram alerts, SMS forwarding and sending the daily summary need the app running on a server. Everything else works the same as the real app.</p>
        </div>
      ) : (
      <div className="card">
        {account ? <>
          <ChangePassword auth={account.auth} toast={toast} />
        </> : <div className="status-line"><Smartphone size={18} className="muted" /><span className="small muted grow">Add this page to your home screen to open it like an app.</span></div>}
        <button type="button" className="btn ghost block" onClick={signOut} style={{ marginTop: 8 }}><LogOut size={18} />Sign out on this device</button>
      </div>
      )}
    </>
  );
}
