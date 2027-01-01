import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { AppShell } from '@/components/AppShell';
import { apiFetch } from '@/lib/apiTransport';
import { serverApiHeaders } from '@/lib/serverEnv';

/**
 * Server-side session check for every protected page. The API remains the authority: it re-checks
 * the session on every data request, so this guard only prevents rendering an empty shell.
 */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const jar = await cookies();
  const cookieHeader = jar
    .getAll()
    .filter((c) => c.name === 'synodos_session' || c.name === '__Host-synodos_session')
    .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
    .join('; ');
  if (!cookieHeader) redirect('/login');
  let user: { id: string; email: string; displayName: string | null } | null = null;
  try {
    const res = await apiFetch('/auth/session', {
      headers: { cookie: cookieHeader, ...serverApiHeaders() },
      cache: 'no-store',
    });
    if (res.ok) user = ((await res.json()) as { user: typeof user }).user;
  } catch {
    user = null;
  }
  if (!user) redirect('/login');
  // The user's time-zone preference drives every displayed timestamp.
  let timeZone = 'UTC';
  try {
    const res = await apiFetch('/settings', {
      headers: { cookie: cookieHeader, ...serverApiHeaders() },
      cache: 'no-store',
    });
    if (res.ok)
      timeZone = ((await res.json()) as { preferences: { timezone: string } }).preferences.timezone;
  } catch {
    timeZone = 'UTC';
  }
  return (
    <AppShell user={user} timeZone={timeZone}>
      {children}
    </AppShell>
  );
}
