'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { ErrorNotice } from '@/components/ui';
import { api, ApiError } from '@/lib/api';

/** null = not yet known; the form stays disabled until the API says email delivery exists. */
type Delivery = boolean | null;

function UnavailableNotice() {
  return (
    <div className="notice notice-warn" role="status" data-testid="reset-email-unavailable">
      <strong>Password reset by email is not available in this environment.</strong> No email
      provider is configured, so no reset link can be sent. Internal staging uses synthetic test
      accounts only: create a new test account instead, or ask the operator.
    </div>
  );
}

export default function ForgotPasswordPage() {
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [delivery, setDelivery] = useState<Delivery>(null);

  useEffect(() => {
    let cancelled = false;
    api<{ passwordResetEmail: boolean }>('/auth/capabilities')
      .then((c) => !cancelled && setDelivery(c.passwordResetEmail === true))
      .catch(() => !cancelled && setDelivery(false)); // fail closed: never imply a mail was sent
    return () => {
      cancelled = true;
    };
  }, []);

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
      if (err instanceof ApiError && err.code === 'EMAIL_DELIVERY_UNAVAILABLE') setDelivery(false);
      else setError(err);
    }
  }

  return (
    <form className="card" onSubmit={onSubmit} noValidate>
      <h1>Reset password</h1>
      <ErrorNotice error={error} />
      {delivery === false ? (
        <UnavailableNotice />
      ) : sent ? (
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
          <button className="btn" type="submit" disabled={delivery !== true}>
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
