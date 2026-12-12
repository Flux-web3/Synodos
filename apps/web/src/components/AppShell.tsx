'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { api } from '@/lib/api';
import { setDisplayTimeZone } from '@/lib/format';
import { clearClientCaches } from '@/lib/pwa';
import { AlertNotifier } from './AlertNotifier';
import { OfflineBanner } from './Pwa';
import { PaperBadge } from './ui';

const NAV: { section: string; items: { href: string; label: string }[] }[] = [
  { section: 'Overview', items: [{ href: '/dashboard', label: 'Dashboard' }] },
  {
    section: 'Signals',
    items: [
      { href: '/discover', label: 'Discover' },
      { href: '/signals', label: 'Signals' },
      { href: '/watchlist', label: 'Watchlist' },
      { href: '/alerts', label: 'Alerts' },
      { href: '/performance', label: 'Performance' },
    ],
  },
  {
    section: 'Research',
    items: [
      { href: '/fundamentals', label: 'Fundamentals' },
      { href: '/markets', label: 'Market discovery' },
      { href: '/probability', label: 'Probability workspace' },
      { href: '/scalp', label: 'Scalp workspace' },
      { href: '/analytics', label: 'Forecast analytics' },
    ],
  },
  {
    section: 'Trading',
    items: [
      { href: '/portfolio', label: 'Portfolio' },
      { href: '/trades', label: 'Trade history' },
      { href: '/reports', label: 'Trade reports' },
    ],
  },
  { section: 'Account', items: [{ href: '/settings', label: 'Settings' }] },
];

export function AppShell({
  user,
  timeZone,
  children,
}: {
  user: { email: string; displayName: string | null };
  timeZone: string;
  children: ReactNode;
}) {
  setDisplayTimeZone(timeZone);
  const pathname = usePathname();
  async function logout() {
    try {
      await api('/auth/logout', { method: 'POST', body: {} });
    } finally {
      await clearClientCaches();
      window.location.assign('/login');
    }
  }
  return (
    <div className="shell">
      <a className="skip-link" href="#main">
        Skip to main content
      </a>
      <nav className="sidebar" aria-label="Main">
        <div className="brand">
          SYNODOS
          <small>Prediction-market research</small>
        </div>
        {NAV.map((s) => (
          <div key={s.section}>
            <div className="nav-section">{s.section}</div>
            {s.items.map((i) => (
              <Link
                key={i.href}
                href={i.href}
                className="nav-link"
                aria-current={
                  pathname === i.href || pathname.startsWith(`${i.href}/`) ? 'page' : undefined
                }
              >
                {i.label}
              </Link>
            ))}
          </div>
        ))}
      </nav>
      <div className="main">
        <header className="topbar">
          <div className="row">
            <PaperBadge />
            <span className="small muted">Live trading is not available in this release.</span>
          </div>
          <div className="row">
            <span className="small" data-testid="current-user">
              {user.displayName ?? user.email}
            </span>
            <button type="button" className="btn btn-secondary" onClick={logout}>
              Sign out
            </button>
          </div>
        </header>
        <main className="content" id="main" tabIndex={-1}>
          <OfflineBanner />
          <AlertNotifier />
          {children}
        </main>
      </div>
    </div>
  );
}
