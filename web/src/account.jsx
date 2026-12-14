import { useState } from 'react';
import { KeyRound } from 'lucide-react';
import { Spinner } from './components.jsx';

const USERNAME = /^[a-z0-9](?:[a-z0-9_-]{0,30}[a-z0-9])?$/;

export function AccountLogin({ auth, usernameDomain }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const username = form.get('username').trim().toLowerCase();
    if (!USERNAME.test(username)) {
      setError('Enter the username your Expense administrator gave you.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const { error: signInError } = await auth.signInWithPassword({
        email: `${username}@${usernameDomain}`, password: form.get('password'),
      });
      if (signInError) setError(signInError.status === 429 ? 'Too many attempts. Try again in a few minutes.' : 'Username or password is incorrect.');
    } catch {
      setError('Unable to sign in. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="login">
      <form className="card" onSubmit={submit}>
        <span className="login-mark" aria-hidden="true"><KeyRound size={24} /></span>
        <h2>Sign in to Expense</h2>
        <label className="f" htmlFor="username">Username</label>
        <input id="username" name="username" className="input" autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={32} required autoFocus />
        <label className="f" htmlFor="password">Password</label>
        <input id="password" name="password" className="input" type="password" autoComplete="current-password" required />
        <p className="err" role="alert">{error}</p>
        <button className="btn block" type="submit" disabled={busy}>{busy && <Spinner />}{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </div>
  );
}

export function ChangePassword({ auth, toast }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const password = data.get('new-password');
    if (password !== data.get('confirm-password')) {
      setError('The passwords do not match.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const { error: updateError } = await auth.updateUser({ password });
      if (updateError) setError(updateError.message);
      else { form.reset(); toast('Password changed'); }
    } catch {
      setError('Unable to change your password. Try again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <details style={{ marginTop: 12 }}>
      <summary>Change password</summary>
      <form onSubmit={submit}>
        <label className="f" htmlFor="new-password">New password</label>
        <input id="new-password" name="new-password" className="input" type="password" autoComplete="new-password" minLength={12} maxLength={72} required />
        <label className="f" htmlFor="confirm-password">Confirm new password</label>
        <input id="confirm-password" name="confirm-password" className="input" type="password" autoComplete="new-password" minLength={12} maxLength={72} required />
        <p className="err" role="alert">{error}</p>
        <button className="btn ghost block" type="submit" disabled={busy}>Save password</button>
      </form>
    </details>
  );
}
