import { notFound } from 'next/navigation';
import { gateConfig, MAX_SECRET_INPUT, STAGING_ACCESS_SESSION_ROUTE } from '@/lib/stagingGate';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Internal staging access' };

const NOTICES: Record<string, string> = {
  denied: 'Access was not granted.',
  limited: 'Too many attempts. Wait and try again later.',
  unavailable: 'Access is temporarily unavailable. Try again later.',
};

/**
 * Staging-only access page (APP_ENV=staging). A plain HTML form posting to the session route: no client
 * JavaScript, and the secret never appears in a URL, storage or the page. Outside staging it does not
 * exist (404).
 */
export default async function StagingAccessPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (gateConfig(process.env).mode === 'off') notFound();
  const params = await searchParams;
  const key = typeof params.e === 'string' ? params.e : '';
  const notice = NOTICES[key];
  return (
    <div className="auth-wrap">
      <div className="auth-card stack">
        <div>
          <div className="auth-brand">SYNODOS</div>
          <div className="small muted">Internal staging — not a public service</div>
        </div>
        <form className="card" method="post" action={STAGING_ACCESS_SESSION_ROUTE}>
          <h1>Internal staging access</h1>
          <p className="small muted">
            This environment is restricted to the SYNODOS founder for internal testing. Enter the
            staging access key to continue to the SYNODOS sign-in. This is not your SYNODOS
            password.
          </p>
          {notice && (
            <div className="notice notice-error" role="alert">
              {notice}
            </div>
          )}
          <div className="field">
            <label htmlFor="secret">Staging access key</label>
            <input
              id="secret"
              name="secret"
              type="password"
              autoComplete="off"
              maxLength={MAX_SECRET_INPUT}
              required
            />
          </div>
          <button className="btn" type="submit">
            Continue
          </button>
        </form>
      </div>
    </div>
  );
}
