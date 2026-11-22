'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { ErrorNotice } from '@/components/ui';
import { api } from '@/lib/api';

export default function ResetPasswordPage() {
  const [token, setToken] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    // The token arrives in the URL fragment, which browsers never send to servers.
    const t = new URLSearchParams(window.location.hash.slice(1)).get('token');
    setToken(t);
    if (t) window.history.replaceState(null, '', window.location.pathname);
  }, []);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    try {
      await api('/auth/password-reset/confirm', {
        method: 'POST',
        body: { token, newPassword: new FormData(e.currentTarget).get('password') },
      });
      setDone(true);
    } catch (err) {
      setError(err);
    }
  }

  return (
    <form className="card" onSubmit={onSubmit} noValidate>
      <h1>Choose a new password</h1>
      <ErrorNotice error={error} />
      {done ? (
        <div className="notice notice-info" role="status">
          Password updated. All existing sessions were signed out.{' '}
          <Link href="/login">Sign in</Link>
        </div>
      ) : token ? (
        <>
          <div className="field">
            <label htmlFor="password">
              New password <span className="hint">At least 12 characters.</span>
            </label>
            <input
              id="password"
              name="password"
              type="password"
              autoComplete="new-password"
              minLength={12}
              required
            />
          </div>
          <button className="btn" type="submit">
            Update password
          </button>
        </>
      ) : (
        <div className="notice notice-error">
          This reset link is missing its token.{' '}
          <Link href="/forgot-password">Request a new link</Link>.
        </div>
      )}
    </form>
  );
}
