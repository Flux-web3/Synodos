'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState, type FormEvent } from 'react';
import { ErrorNotice } from '@/components/ui';
import { clearOtherAnalyses } from '@/lib/analyses';
import { api } from '@/lib/api';
import { safeNext } from '@/lib/safeNext';
import { clearClientCaches } from '@/lib/pwa';

function LoginForm() {
  const params = useSearchParams();
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const { user } = await api<{ user: { id: string } }>('/auth/login', {
        method: 'POST',
        body: { email: form.get('email'), password: form.get('password') },
      });
      clearOtherAnalyses(user.id);
      await clearClientCaches(); // a new session never inherits another account's client state
      window.location.assign(safeNext(params.get('next')));
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate>
      <h1>Sign in to SYNODOS</h1>
      <p className="small muted">
        Your SYNODOS account only — this is not a login to any prediction-market venue. SYNODOS
        never asks for venue usernames, passwords, seed phrases or private keys.
      </p>
      <ErrorNotice error={error} />
      <div className="field">
        <label htmlFor="email">Email</label>
        <input id="email" name="email" type="email" autoComplete="email" required />
      </div>
      <div className="field">
        <label htmlFor="password">Password</label>
        <input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
        />
      </div>
      <div className="row">
        <button className="btn" type="submit" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        <Link href="/forgot-password">Forgot password?</Link>
      </div>
      <p className="small">
        No account? <Link href="/register">Create one</Link>
      </p>
    </form>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
