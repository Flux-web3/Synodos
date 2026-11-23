import { notFound } from 'next/navigation';
import { gateConfig, MAX_SECRET_INPUT, STAGING_ACCESS_SESSION_ROUTE } from '@/lib/stagingGate';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Staging access' };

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
          <div className="small muted">Staging environment — not a public service</div>
        </div>
        <form className="card" method="post" action={STAGING_ACCESS_SESSION_ROUTE}>
          <h1>Staging access</h1>
          <p className="small muted">
            This is an access-restricted SYNODOS staging environment for invited testers. It is not
            the public SYNODOS service.
          </p>
          <ul className="small muted">
            <li>The staging access key is not your SYNODOS password.</li>
            <li>
              Entering it does not create a SYNODOS account. You still sign in with, or create, your
              own SYNODOS account.
            </li>
            <li>Market data here is synthetic and all trading is simulated (paper only).</li>
          </ul>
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
