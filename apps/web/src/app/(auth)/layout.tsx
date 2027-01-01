import type { ReactNode } from 'react';

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="auth-wrap">
      <aside className="auth-aside" aria-label="About SYNODOS">
        <div className="auth-brand">SYNODOS</div>
        <div>
          <p className="lead">Independent research for prediction markets.</p>
          <ul>
            <li>
              <strong>Analyse</strong> any event: its outcomes, rules, prices and evidence.
            </li>
            <li>
              <strong>Compare</strong> an independent estimate with the market, uncertainty
              included.
            </li>
            <li>
              <strong>Practise</strong> on simulated markets, with a record of every decision.
            </li>
          </ul>
        </div>
        <p className="small muted">Paper trading only. Current markets and events are simulated.</p>
      </aside>
      <main className="auth-card stack">
        <div className="auth-brand">SYNODOS</div>
        {children}
        <p className="small muted">No real money is used and no orders are sent to any venue.</p>
      </main>
    </div>
  );
}
