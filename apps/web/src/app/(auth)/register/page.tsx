'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { ErrorNotice } from '@/components/ui';
import { clearOtherAnalyses } from '@/lib/analyses';
import { api } from '@/lib/api';
import { clearClientCaches } from '@/lib/pwa';

export default function RegisterPage() {
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [mismatch, setMismatch] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    if (form.get('password') !== form.get('confirm')) {
      setMismatch(true);
      return;
    }
    setMismatch(false);
    setBusy(true);
    setError(null);
    try {
      const displayName = String(form.get('displayName') ?? '').trim();
      const { user } = await api<{ user: { id: string } }>('/auth/register', {
        method: 'POST',
        body: {
          email: form.get('email'),
          password: form.get('password'),
          displayName: displayName || null,
        },
      });
      clearOtherAnalyses(user.id);
      await clearClientCaches(); // a new session never inherits another account's client state
      window.location.assign('/dashboard');
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate>
      <h1>Create account</h1>
      <ErrorNotice error={error} />
      <div className="field">
        <label htmlFor="displayName">
          Display name <span className="hint">(optional)</span>
        </label>
        <input id="displayName" name="displayName" autoComplete="nickname" maxLength={100} />
      </div>
      <div className="field">
        <label htmlFor="email">Email</label>
        <input id="email" name="email" type="email" autoComplete="email" required />
      </div>
      <div className="field">
        <label htmlFor="password">
          Password <span className="hint">At least 12 characters. A passphrase works well.</span>
        </label>
        <input
          id="password"
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={12}
          maxLength={128}
          required
        />
      </div>
      <div className="field">
        <label htmlFor="confirm">Confirm password</label>
        <input
          id="confirm"
          name="confirm"
          type="password"
          autoComplete="new-password"
          required
          aria-invalid={mismatch}
          aria-describedby={mismatch ? 'confirm-error' : undefined}
        />
        {mismatch && (
          <span className="small neg" role="alert" id="confirm-error">
            Passwords do not match.
          </span>
        )}
      </div>
      <p className="small muted">
        This creates your SYNODOS account — it is not a prediction-market venue account. It starts
        with a simulated paper balance. SYNODOS never asks for venue usernames, passwords, seed
        phrases or private keys.
      </p>
      <button className="btn" type="submit" disabled={busy}>
        {busy ? 'Creating account…' : 'Create account'}
      </button>
      <p className="small">
        Already registered? <Link href="/login">Sign in</Link>
      </p>
    </form>
  );
}
