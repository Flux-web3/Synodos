'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { ErrorNotice } from '@/components/ui';
import { api } from '@/lib/api';

export default function ForgotPasswordPage() {
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    try {
      await api('/auth/password-reset/request', {
        method: 'POST',
        body: { email: new FormData(e.currentTarget).get('email') },
      });
      setSent(true);
    } catch (err) {
      setError(err);
    }
  }

  return (
    <form className="card" onSubmit={onSubmit} noValidate>
      <h1>Reset password</h1>
      <ErrorNotice error={error} />
      {sent ? (
        <div className="notice notice-info" role="status">
          If an account exists for that address, a reset link has been sent. The link expires in 30
          minutes.
        </div>
      ) : (
        <>
          <div className="field">
            <label htmlFor="email">Email</label>
            <input id="email" name="email" type="email" autoComplete="email" required />
          </div>
          <button className="btn" type="submit">
            Send reset link
          </button>
        </>
      )}
      <p className="small">
        <Link href="/login">Back to sign in</Link>
      </p>
    </form>
  );
}
