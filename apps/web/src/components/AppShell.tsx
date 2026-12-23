'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { clearAllAnalyses } from '@/lib/analyses';
import { api } from '@/lib/api';
import { setDisplayTimeZone } from '@/lib/format';
import { BAR, currentDestination, DESTINATIONS, sectionTabs, type Destination } from '@/lib/nav';
import { clearClientCaches } from '@/lib/pwa';
import { AlertNotifier } from './AlertNotifier';
import { Icon } from './Icon';
import { OfflineBanner } from './Pwa';
import { ThemeControl } from './ThemeControl';
import { PaperBadge } from './ui';
import { UserContext } from './UserContext';

function NavLink({ d, current }: { d: Destination; current: Destination | undefined }) {
  return (
    <Link
      href={d.href}
      className={`nav-link${d.href === '/settings' ? ' nav-gap' : ''}`}
      aria-current={current === d ? 'page' : undefined}
    >
      <Icon name={d.icon} />
      {d.label}
    </Link>
  );
}

/** Scroll a tab strip sideways so its current tab shows on a phone; the page itself never moves. */
function showInStrip(tab: HTMLElement | null) {
  const strip = tab?.parentElement;
  if (tab && strip) strip.scrollLeft = tab.offsetLeft - strip.offsetLeft - 16;
}

export function AppShell({
  user,
  timeZone,
  children,
}: {
  user: { id: string; email: string; displayName: string | null };
  timeZone: string;
  children: ReactNode;
}) {
  setDisplayTimeZone(timeZone);
  const pathname = usePathname();
  const router = useRouter();
  const current = currentDestination(pathname);
  const section = sectionTabs(pathname);
  const [unread, setUnread] = useState(0);
  const menu = useRef<HTMLDialogElement>(null);
  useEffect(() => menu.current?.close(), [pathname]);

  async function logout() {
    try {
      await api('/auth/logout', { method: 'POST', body: {} });
    } finally {
      clearAllAnalyses();
      await clearClientCaches();
      window.location.assign('/login');
    }
  }
  function search(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const q = String(new FormData(e.currentTarget).get('q') ?? '').trim();
    router.push(q ? `/discover?q=${encodeURIComponent(q)}` : '/discover');
  }
  const name = user.displayName ?? user.email;
  const inBar = current && BAR.includes(current.href);

  return (
    <UserContext value={user.id}>
      <div className="shell">
        <a className="skip-link" href="#main">
          Skip to main content
        </a>
        <nav className="sidebar" aria-label="Main">
          <div className="brand">SYNODOS</div>
          {DESTINATIONS.map((d) => (
            <NavLink key={d.href} d={d} current={current} />
          ))}
          <p className="sidebar-foot tiny muted">Live trading is not available in this release.</p>
        </nav>
        <div className="main">
          <header className="topbar">
            <span className="brand">SYNODOS</span>
            <form className="topbar-search" onSubmit={search}>
              <Icon name="search" />
              <input
                name="q"
                aria-label="Find an event"
                placeholder="Find an event"
                maxLength={120}
                autoComplete="off"
              />
            </form>
            <div className="topbar-end">
              <PaperBadge />
              <Link
                href="/alerts"
                className="icon-btn"
                aria-label={unread ? `Alert inbox, ${unread} unread` : 'Alert inbox'}
              >
                <Icon name="alerts" />
                {unread > 0 && (
                  <span className="count" aria-hidden="true">
                    {unread > 99 ? '99+' : unread}
                  </span>
                )}
              </Link>
              <span className="small current-user desktop-only" data-testid="current-user">
                {name}
              </span>
              <button type="button" className="btn btn-secondary desktop-only" onClick={logout}>
                Sign out
              </button>
            </div>
          </header>
          <main className="content" id="main" tabIndex={-1}>
            <OfflineBanner />
            <AlertNotifier onUnread={setUnread} />
            {section && (
              <nav className="section-tabs" aria-label={section.label}>
                {section.tabs.map((t) => (
                  <Link
                    key={t.href}
                    href={t.href}
                    aria-current={pathname === t.href ? 'page' : undefined}
                    ref={pathname === t.href ? showInStrip : undefined}
                  >
                    {t.label}
                  </Link>
                ))}
              </nav>
            )}
            {children}
          </main>
        </div>
        <nav className="bottombar" aria-label="Main">
          {DESTINATIONS.filter((d) => BAR.includes(d.href))
            .sort((a, b) => BAR.indexOf(a.href) - BAR.indexOf(b.href))
            .map((d) => (
              <Link key={d.href} href={d.href} aria-current={current === d ? 'page' : undefined}>
                <Icon name={d.icon} />
                {d.label}
              </Link>
            ))}
          <button
            type="button"
            aria-haspopup="dialog"
            aria-current={current && !inBar ? 'true' : undefined}
            onClick={() => menu.current?.showModal()}
          >
            <Icon name="menu" />
            More
          </button>
        </nav>
        <dialog
          ref={menu}
          className="menu"
          aria-label="Menu"
          onClick={(e) => e.target === e.currentTarget && e.currentTarget.close()}
        >
          <div className="row row-between">
            <span className="small">
              Signed in as <strong>{name}</strong>
            </span>
            <button
              type="button"
              className="icon-btn"
              aria-label="Close menu"
              onClick={() => menu.current?.close()}
            >
              <Icon name="close" />
            </button>
          </div>
          <div className="menu-links">
            {DESTINATIONS.map((d) => (
              <NavLink key={d.href} d={d} current={current} />
            ))}
          </div>
          <ThemeControl name="theme-menu" />
          <p className="small muted">Live trading is not available in this release.</p>
          <button type="button" className="btn btn-secondary" onClick={logout}>
            <Icon name="signout" />
            Sign out
          </button>
        </dialog>
      </div>
    </UserContext>
  );
}
