import type { ReactNode } from 'react';

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className="auth-wrap">
      <div className="auth-card stack">
        <div>
          <div className="auth-brand">SYNODOS</div>
          <div className="small muted">Prediction-market research and paper trading</div>
        </div>
        {children}
        <p className="small muted">
          This release supports paper (simulated) trading only. No real money is used and no orders
          are sent to any venue.
        </p>
      </div>
    </main>
  );
}
