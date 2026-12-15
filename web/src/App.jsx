import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BarChart3, HandCoins, Home, KeyRound, List, Mic, Plus, Settings, Wallet, Zap } from 'lucide-react';
import { api, getCode, setCode, setAccountToken, ApiError, PREVIEW } from './api.js';
import { AccountLogin } from './account.jsx';
import { fmt, longDate } from './lib.js';
import { EntryDetail } from './detail.jsx';
import { LoadFailure, LoadingState, Sheet, Toast } from './components.jsx';
import { EntryForm, RepeatForm } from './forms.jsx';
import { HomeScreen, HistoryScreen, StatsScreen, AutoScreen, SettingsScreen } from './screens.jsx';
import { LoansScreen, LoanForm, LoanDetail } from './loans.jsx';
import { MeetingsScreen } from './meetings.jsx';
import { ProfileAvatar, useProfilePhoto } from './profile.jsx';

const TABS = [
  { id: 'home', label: 'Home', icon: Home, title: 'Today' },
  { id: 'history', label: 'History', icon: List, title: 'History' },
  { id: 'loans', label: 'Loans', icon: HandCoins, title: 'Loans' },
  { id: 'stats', label: 'Stats', icon: BarChart3, title: 'Month totals' },
  { id: 'auto', label: 'Automations', icon: Zap, title: 'Automations' },
];
// Settings opens from the gear button in the header, not the bottom bar.
// Meetings (Khmer and English transcriber) opens from the mic button; it needs the server, so not in the preview build.
const PAGES = [...TABS, { id: 'meetings', title: 'Meetings' }, { id: 'settings', title: 'Settings' }];

// What the reader found in an alert, with gaps marked.
function ReadOut({ p }) {
  const rows = [
    ['Amount', p.amount != null ? fmt(p.amount, p.cur || 'USD') : null],
    ['In or out', p.type ? (p.type === 'in' ? 'Money in' : 'Money out') : null],
    ['Date', p.date ? `${longDate(p.date)}${p.time ? ', ' + p.time : ''}` : null],
    ['Payee', p.counterparty], ['Bank', p.bank], ['Transaction ID', p.ref],
  ];
  return (
    <div className="dlist readout">
      {rows.map(([k, v]) => <div className="drow" key={k}><span className="muted">{k}</span><span className={v ? '' : 'missing'}>{v || 'Not found'}</span></div>)}
    </div>
  );
}

function Login({ onDone, error }) {
  const [code, setVal] = useState('');
  return (
    <div className="login">
      <form className="card" onSubmit={(e) => { e.preventDefault(); setCode(code.trim()); onDone(); }}>
        <span className="login-mark" aria-hidden="true"><KeyRound size={24} /></span>
        <h2>Money in and out</h2>
        <label className="f" htmlFor="code">Access code</label>
        <input id="code" className="input" type="password" autoComplete="current-password" value={code} onChange={(e) => setVal(e.target.value)} autoFocus />
        <p className="err" role="alert">{error}</p>
        <button className="btn block" type="submit" disabled={!code.trim()}>Open</button>
        <p className="muted small">This is the APP_TOKEN set on your server.</p>
      </form>
    </div>
  );
}

function StartupScreen({ label = 'Loading Expense…', error, onRetry }) {
  return <div className="startup">{error ? <LoadFailure message={error} onRetry={onRetry} /> : <LoadingState label={label} layout="overview" />}</div>;
}

export default function App() {
  if (PREVIEW) return <Tracker />;
  return <ServerApp />;
}

function ServerApp() {
  const [state, setState] = useState(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    async function setup() {
      const config = await api('GET', '/auth/config').catch((error) => {
        if ([401, 404].includes(error.status)) return { mode: 'code' };
        throw error;
      });
      if (config.mode === 'account') {
        const { createClient } = await import('@supabase/supabase-js');
        if (!active) return;
        const client = createClient(config.url, config.publicKey, { auth: { detectSessionInUrl: false } });
        setCode('');
        setAccountToken('');
        setState({ client, usernameDomain: config.usernameDomain });
      } else if (active) {
        setState({ client: null });
      }
    }
    setup().catch((error) => { if (active) setState({ error: error.message }); });
    return () => { active = false; };
  }, [attempt]);

  if (!state) return <StartupScreen />;
  if (state.error) return <StartupScreen error={state.error} onRetry={() => { setState(null); setAttempt((value) => value + 1); }} />;
  return state.client ? <AccountApp {...state} /> : <Tracker />;
}

function AccountApp({ client, usernameDomain }) {
  const { auth } = client;
  const [session, setSession] = useState(undefined);
  useEffect(() => {
    let lastUser;
    const { data: { subscription } } = auth.onAuthStateChange((_event, next) => {
      if (lastUser && next && lastUser !== next.user.id) {
        setAccountToken('');
        window.location.reload();
        return;
      }
      lastUser = next?.user.id;
      setAccountToken(next?.access_token || '');
      setSession(next);
    });
    return () => subscription.unsubscribe();
  }, [auth]);
  if (session === undefined) return <StartupScreen label="Checking your session…" />;
  if (!session) return <AccountLogin auth={auth} usernameDomain={usernameDomain} />;
  return <SignedInApp key={session.user.id} client={client} user={session.user} />;
}

function SignedInApp({ client, user }) {
  const profile = useProfilePhoto(client.storage, user.id);
  return <Tracker account={{ auth: client.auth, username: user.email.split('@')[0], profile }} />;
}

function Tracker({ account = null }) {
  const [meta, setMeta] = useState(null);
  const [metaError, setMetaError] = useState('');
  const [authError, setAuthError] = useState('');
  const [needLogin, setNeedLogin] = useState(false);
  const [tab, setTab] = useState(() => (PAGES.some((t) => t.id === location.hash.slice(1)) ? location.hash.slice(1) : 'home'));
  const [month, setMonth] = useState(null);
  const [byMonth, setByMonth] = useState({});
  const [entriesError, setEntriesError] = useState('');
  const [version, setVersion] = useState(0);
  const [sheet, setSheet] = useState(null);
  const [autoView, setAutoView] = useState('alerts');
  const [toast, setToast] = useState(null);
  const [hidden, setHidden] = useState(() => new Set()); // entries deleted but still undoable
  const toastTimer = useRef(0);
  const pendingDelete = useRef(null);

  const showToast = useCallback((text, undo = null) => {
    clearTimeout(toastTimer.current);
    setToast({ text, undo });
    toastTimer.current = setTimeout(() => setToast(null), undo ? 5000 : 3000);
  }, []);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  const close = useCallback(() => setSheet(null), []);

  // Load meta (also checks the access code).
  useEffect(() => {
    let active = true;
    setMetaError('');
    api('GET', '/meta').then((m) => {
      if (!active) return;
      setMeta(m); setNeedLogin(false);
      setMonth((cur) => cur || m.today.slice(0, 7));
      if (PREVIEW || m.meetingsAvailable === false) {
        setTab((current) => current === 'meetings' ? 'home' : current);
      }
    }).catch((e) => {
      if (!active) return;
      if (e instanceof ApiError && e.status === 401) {
        if (account) account.auth.signOut({ scope: 'local' });
        else { setNeedLogin(true); setAuthError(getCode() ? 'That access code did not work.' : ''); }
      }
      else { setMetaError(e.message); showToast(e.message); }
    });
    return () => { active = false; };
  }, [version, showToast, account?.auth]);

  const curMonth = meta?.today.slice(0, 7);
  useEffect(() => {
    if (!meta || !month) return;
    let active = true;
    setEntriesError('');
    const months = [...new Set([curMonth, month])];
    Promise.all(months.map((m) => api('GET', `/entries?month=${m}`)))
      .then((lists) => {
        if (active) setByMonth((previous) => ({ ...previous, ...Object.fromEntries(months.map((m, i) => [m, lists[i]])) }));
      })
      .catch((e) => { if (active) { setEntriesError(e.message); showToast(e.message); } });
    return () => { active = false; };
  }, [meta, month, curMonth, showToast]);

  useEffect(() => { history.replaceState(null, '', tab === 'home' ? location.pathname : '#' + tab); window.scrollTo(0, 0); }, [tab]);

  // Preview: refresh when saved data changes on another device.
  useEffect(() => {
    if (PREVIEW) import('@local').then(({ onStoreChange }) => onStoreChange(refresh));
  }, [refresh]);

  // Pick up new bank alerts and repeat payments when you come back to the app.
  useEffect(() => {
    const onVis = () => { if (document.visibilityState === 'visible') refresh(); };
    document.addEventListener('visibilitychange', onVis);
    const flush = () => { if (pendingDelete.current) api('DELETE', `/entries/${pendingDelete.current.id}`).catch(() => {}); };
    window.addEventListener('pagehide', flush);
    return () => {
      clearTimeout(pendingDelete.timer);
      clearTimeout(toastTimer.current);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', flush);
    };
  }, [refresh]);

  const visible = (list) => (list || []).filter((e) => !hidden.has(e.id));
  const monthEntries = visible(byMonth[curMonth]);
  const selEntries = visible(byMonth[month]);
  const recent = useMemo(() => {
    const r = { in: [], out: [] };
    for (const e of monthEntries) if (!r[e.type].includes(e.cat)) r[e.type].push(e.cat);
    return r;
  }, [monthEntries]);

  if (needLogin) return <Login error={authError} onDone={() => { setAuthError(''); refresh(); }} />;
  if (!meta || !month) return <StartupScreen error={metaError} onRetry={refresh} />;

  const openEntry = (e) => setSheet({ kind: 'detail', entry: e });
  const addEntry = () => setSheet({ kind: 'entry', entry: { cur: meta.settings.defaultCur } });

  const saveEntry = async (values) => {
    const old = sheet.entry;
    const saved = old.id ? await api('PUT', `/entries/${old.id}`, values) : await api('POST', '/entries', values);
    close();
    if (saved.date.slice(0, 7) !== month && !old.id) setMonth(saved.date.slice(0, 7));
    showToast(old.id ? 'Changes saved' : `${saved.type === 'in' ? 'Money in' : 'Money out'} saved: ${fmt(saved.amount, saved.cur)}`);
    refresh();
  };

  const finishDelete = async () => {
    const e = pendingDelete.current;
    if (!e) return;
    pendingDelete.current = null;
    try { await api('DELETE', `/entries/${e.id}`); } catch (err) { showToast(err.message); }
    setHidden((h) => { const n = new Set(h); n.delete(e.id); return n; });
    refresh();
  };
  const deleteEntry = () => {
    const e = sheet.entry;
    close();
    if (pendingDelete.current) finishDelete();
    pendingDelete.current = e;
    setHidden((h) => new Set(h).add(e.id));
    showToast('Payment deleted', true);
    clearTimeout(pendingDelete.timer);
    pendingDelete.timer = setTimeout(finishDelete, 5000);
  };
  const undo = () => {
    clearTimeout(pendingDelete.timer);
    const e = pendingDelete.current;
    pendingDelete.current = null;
    if (e) setHidden((h) => { const n = new Set(h); n.delete(e.id); return n; });
    setToast(null);
  };

  const acceptAlert = async (values) => {
    const r = await api('POST', `/alerts/${sheet.alert.id}/accept`, values);
    close();
    showToast(r.entry ? `Logged ${fmt(r.entry.amount, r.entry.cur)} · ${r.entry.cat}` : 'This one was already logged');
    refresh();
  };
  const dismissAlert = async () => {
    await api('POST', `/alerts/${sheet.alert.id}/dismiss`);
    close(); showToast('Alert dismissed'); refresh();
  };
  const saveRepeat = async (values) => {
    const r = sheet.item;
    await (r.id ? api('PUT', `/recurring/${r.id}`, values) : api('POST', '/recurring', values));
    close(); showToast(r.id ? 'Repeat payment updated' : 'Repeat payment added'); refresh();
  };
  const loanPeople = async () => [...new Set((await api('GET', '/loans').catch(() => [])).map((l) => l.person))];
  const addLoan = async () => setSheet({ kind: 'loanForm', loan: { cur: meta.settings.defaultCur }, people: await loanPeople() });
  const openLoan = (l) => setSheet({ kind: 'loan', id: l.id });
  const saveLoan = async (values) => {
    const old = sheet.loan;
    const saved = old.id ? await api('PUT', `/loans/${old.id}`, values) : await api('POST', '/loans', values);
    setSheet({ kind: 'loan', id: saved.id });
    showToast(old.id ? 'Loan updated' : `Saved: ${saved.dir === 'lent' ? `${saved.person} owes you` : `you owe ${saved.person}`} ${fmt(saved.amount, saved.cur)}`);
    refresh();
  };
  const deleteRepeat = async () => {
    await api('DELETE', `/recurring/${sheet.item.id}`);
    close(); showToast('Repeat payment deleted'); refresh();
  };

  const T = PAGES.find((t) => t.id === tab);
  const showMeetings = !PREVIEW && meta.meetingsAvailable !== false;
  const entriesLoading = tab === 'home' ? !byMonth[curMonth] : ['history', 'stats'].includes(tab) && !byMonth[month];
  const createLabel = tab === 'loans' ? 'Add a loan' : tab === 'home' || tab === 'history' ? 'Add a payment' : '';
  return (
    <>
      <div className="app" data-page={tab} data-create={createLabel ? 'true' : undefined}>
        <nav className="nav" aria-label="Main">
          <div className="nav-in">
            <div className="nav-brand"><span aria-hidden="true"><Wallet size={22} /></span>Expense</div>
            {TABS.map(({ id, label, icon: I }) => (
              <button key={id} type="button" data-tab={id} aria-current={tab === id ? 'page' : undefined} onClick={() => setTab(id)}>
                <span className="nav-icon"><I size={20} aria-hidden="true" /></span>
                <span>{label}</span>
                {id === 'auto' && meta.pendingAlerts > 0 && <span className="badge" aria-label={`${meta.pendingAlerts} to review`}>{meta.pendingAlerts > 99 ? '99+' : meta.pendingAlerts}</span>}
              </button>
            ))}
          </div>
        </nav>
        <header className="top">
          <div>{tab === 'home' && <p className="sub">{longDate(meta.today)}</p>}<h1 id="page-title">{T.title}</h1></div>
          <div className="top-btns">
            {showMeetings && tab !== 'meetings' && <button type="button" className="icon-btn" aria-label="Meetings" onClick={() => setTab('meetings')}><Mic size={20} /></button>}
            {tab !== 'settings' && <button type="button" className={`icon-btn${account ? ' profile-link' : ''}`} aria-label={account ? 'Settings and profile' : 'Settings'} onClick={() => setTab('settings')}>
              {account ? <ProfileAvatar src={account.profile.src} username={account.username} /> : <Settings size={20} />}
            </button>}
            {createLabel && <button type="button" className="fab" aria-label={createLabel} onClick={tab === 'loans' ? addLoan : addEntry}>
              <Plus size={22} aria-hidden="true" /><span>{createLabel}</span>
            </button>}
          </div>
        </header>
        <main className="page-enter" aria-labelledby="page-title" key={tab}>
          {tab === 'home' && (entriesLoading ? entriesError
            ? <LoadFailure message={entriesError} onRetry={refresh} />
            : <LoadingState label="Loading your balances…" layout="overview" />
            : <HomeScreen meta={meta} monthEntries={monthEntries} version={version} onOpen={openEntry} onAdd={addEntry}
            goReview={() => { setAutoView('alerts'); setTab('auto'); }} goRepeat={() => { setAutoView('repeat'); setTab('auto'); }}
            goHistory={() => { setMonth(curMonth); setTab('history'); }} goLoans={() => setTab('loans')} />)}
          {tab === 'loans' && <LoansScreen meta={meta} version={version} onOpen={openLoan} onAdd={addLoan} />}
          {tab === 'history' && <HistoryScreen meta={meta} month={month} setMonth={setMonth} entries={selEntries} onOpen={openEntry}
            loading={entriesLoading} error={entriesError} onRetry={refresh} />}
          {tab === 'stats' && <StatsScreen meta={meta} month={month} setMonth={setMonth} entries={selEntries}
            loading={entriesLoading} error={entriesError} onRetry={refresh} />}
          {tab === 'auto' && <AutoScreen meta={meta} version={version} view={autoView} setView={setAutoView} onOpen={openEntry} onChanged={refresh} toast={showToast}
            onReview={(a) => setSheet({ kind: 'alert', alert: a })} onEditRepeat={(r) => setSheet({ kind: 'repeat', item: r })} />}
          {tab === 'meetings' && showMeetings && <MeetingsScreen toast={showToast} />}
          {tab === 'settings' && <SettingsScreen meta={meta} month={month} onChanged={refresh} toast={showToast} account={account}
            signOut={async () => {
              if (account) {
                await finishDelete();
                const { error } = await account.auth.signOut({ scope: 'local' });
                if (error) showToast(error.message);
              } else { setCode(''); setMeta(null); setNeedLogin(true); }
            }} />}
        </main>
      </div>

      {sheet?.kind === 'detail' && (
        <Sheet title="Payment details" onClose={close}>
          <EntryDetail entry={sheet.entry} onOpenLoan={openLoan} onEdit={() => setSheet({ kind: 'entry', entry: sheet.entry })} onDelete={deleteEntry} />
        </Sheet>
      )}
      {sheet?.kind === 'entry' && (
        <Sheet title={sheet.entry.id ? 'Edit payment' : 'Add a payment'} onClose={close}>
          <EntryForm key={sheet.entry.id || 'new'} initial={sheet.entry} today={meta.today} categories={meta.categories} recent={recent}
            submitLabel={sheet.entry.id ? 'Save changes' : 'Save'} onSubmit={saveEntry} onDelete={sheet.entry.id ? deleteEntry : null} />
        </Sheet>
      )}
      {sheet?.kind === 'alert' && (
        <Sheet title="Check this alert" onClose={close}>
          <div className="raw">{sheet.alert.rawText}</div>
          {sheet.alert.reasons.map((r) => <div className="reason" key={r}>{r}</div>)}
          <ReadOut p={sheet.alert.parsed || {}} />
          <h3>Fix anything missing, then log it</h3>
          <EntryForm initial={{ ...sheet.alert.parsed, type: sheet.alert.parsed?.type || 'out', note: sheet.alert.parsed?.counterparty || '', source: 'bank', bank: sheet.alert.parsed?.bank, ref: sheet.alert.parsed?.ref }}
            today={meta.today} categories={meta.categories} recent={recent} submitLabel="Log it" onSubmit={acceptAlert} />
          <button type="button" className="btn ghost block" style={{ marginTop: 8 }} onClick={dismissAlert}>Not a payment, dismiss</button>
        </Sheet>
      )}
      {sheet?.kind === 'repeat' && (
        <Sheet title={sheet.item.id ? 'Edit repeat payment' : 'New repeat payment'} onClose={close}>
          <RepeatForm initial={{ cur: meta.settings.defaultCur, ...sheet.item }} today={meta.today} categories={meta.categories}
            onSubmit={saveRepeat} onDelete={sheet.item.id ? deleteRepeat : null} />
        </Sheet>
      )}
      {sheet?.kind === 'loan' && (
        <Sheet title="Loan" onClose={close}>
          <LoanDetail key={sheet.id} id={sheet.id} today={meta.today} toast={showToast} onChanged={refresh}
            onEdit={async (l) => setSheet({ kind: 'loanForm', loan: l, people: await loanPeople() })}
            onDeleted={() => { close(); showToast('Loan deleted'); refresh(); }} />
        </Sheet>
      )}
      {sheet?.kind === 'loanForm' && (
        <Sheet title={sheet.loan.id ? 'Edit loan' : 'New loan'} onClose={close}>
          <LoanForm initial={sheet.loan} today={meta.today} people={sheet.people} onSubmit={saveLoan} />
        </Sheet>
      )}
      <Toast toast={toast} onUndo={undo} />
    </>
  );
}
