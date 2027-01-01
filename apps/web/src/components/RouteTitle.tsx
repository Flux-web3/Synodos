'use client';

import { usePathname } from 'next/navigation';

// Every page gets a descriptive document title (WCAG 2.4.2). Most screens are client components and cannot
// export Next.js metadata, so the title is derived from the route here and rendered as a React 19 <title>,
// which React hoists into <head> (the root layout sets no metadata title, so there is exactly one). Detail pages use their type, not
// user or market text, so titles never leak content into browser history or tab lists beyond the page type.
const TITLES: [RegExp, string][] = [
  [/^\/login$/, 'Sign in'],
  [/^\/register$/, 'Create account'],
  [/^\/forgot-password$/, 'Reset your password'],
  [/^\/reset-password$/, 'Choose a new password'],
  [/^\/staging-access$/, 'Staging access'],
  [/^\/dashboard$/, 'Home'],
  [/^\/analyse$/, 'Analyse an event'],
  [/^\/fundamentals$/, 'Fundamentals'],
  [/^\/discover$/, 'Discover'],
  [/^\/discover\/[^/]+$/, 'Event'],
  [/^\/signals$/, 'Signals'],
  [/^\/signals\/[^/]+$/, 'Signal'],
  [/^\/watchlist$/, 'Watchlist'],
  [/^\/alerts$/, 'Alerts'],
  [/^\/performance$/, 'Model & signals'],
  [/^\/analytics$/, 'Your forecasts'],
  [/^\/markets$/, 'Markets'],
  [/^\/markets\/[^/]+$/, 'Market'],
  [/^\/probability$/, 'Probability workspace'],
  [/^\/scalp$/, 'Scalp workspace'],
  [/^\/portfolio$/, 'Portfolio'],
  [/^\/trades$/, 'Trade history'],
  [/^\/decisions\/[^/]+$/, 'Risk decision'],
  [/^\/reports$/, 'Trade reports'],
  [/^\/reports\/[^/]+$/, 'Trade Decision Report'],
  [/^\/settings$/, 'Settings'],
];

export function routeTitle(pathname: string): string {
  const hit = TITLES.find(([re]) => re.test(pathname));
  return hit ? `${hit[1]} · SYNODOS` : 'Page not found · SYNODOS';
}

export function RouteTitle() {
  return <title>{routeTitle(usePathname())}</title>;
}
