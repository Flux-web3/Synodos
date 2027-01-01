import type { IconName } from '@/components/Icon';

/**
 * Single source for navigation: primary destinations, the section tabs inside them, and page titles.
 * A destination is current for every route in its section.
 */
export interface Destination {
  href: string;
  label: string;
  icon: IconName;
  /** `records`: where the records of a list open when that is not below the list itself. */
  tabs?: { href: string; label: string; title: string; records?: string }[];
}

export const DESTINATIONS: Destination[] = [
  { href: '/dashboard', label: 'Home', icon: 'home' },
  { href: '/analyse', label: 'Analyse', icon: 'analyse' },
  {
    href: '/discover',
    label: 'Discover',
    icon: 'discover',
    tabs: [
      { href: '/discover', label: 'Events', title: 'Discover' },
      { href: '/markets', label: 'Markets', title: 'Markets' },
      { href: '/fundamentals', label: 'Fundamentals', title: 'Fundamentals' },
    ],
  },
  { href: '/signals', label: 'Signals', icon: 'signals' },
  { href: '/watchlist', label: 'Watchlist', icon: 'watchlist' },
  { href: '/alerts', label: 'Alerts', icon: 'alerts' },
  {
    href: '/portfolio',
    label: 'Portfolio',
    icon: 'portfolio',
    tabs: [
      { href: '/portfolio', label: 'Positions', title: 'Portfolio' },
      { href: '/probability', label: 'Probability workspace', title: 'Probability workspace' },
      { href: '/scalp', label: 'Scalp workspace', title: 'Scalp workspace' },
      { href: '/trades', label: 'Trade history', title: 'Trade history', records: '/decisions' },
      { href: '/reports', label: 'Trade reports', title: 'Trade reports' },
    ],
  },
  {
    href: '/analytics',
    label: 'Performance',
    icon: 'performance',
    tabs: [
      { href: '/analytics', label: 'Your forecasts', title: 'Your forecasts' },
      { href: '/performance', label: 'Model & signals', title: 'Model & signals' },
    ],
  },
  { href: '/settings', label: 'Settings', icon: 'settings' },
];

/** The phone and tablet bar shows these; the menu lists every destination. */
export const BAR = ['/dashboard', '/discover', '/analyse', '/signals'];

const under = (pathname: string, href: string) =>
  pathname === href || pathname.startsWith(`${href}/`);

export const currentDestination = (pathname: string): Destination | undefined =>
  DESTINATIONS.find(
    (d) =>
      under(pathname, d.href) ||
      d.tabs?.some((t) => under(pathname, t.href) || (t.records && under(pathname, t.records))),
  );

/** Section tabs are shown on index pages only; a detail page has its own way back. */
export const sectionTabs = (pathname: string) => {
  const d = currentDestination(pathname);
  return d?.tabs?.some((t) => t.href === pathname) ? { label: d.label, tabs: d.tabs } : null;
};
