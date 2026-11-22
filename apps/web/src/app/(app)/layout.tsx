import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { AppShell } from '@/components/AppShell';
import { serverApiOrigin } from '@/lib/serverEnv';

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
  let user: { email: string; displayName: string | null } | null = null;
  try {
    const res = await fetch(`${serverApiOrigin()}/auth/session`, {
      headers: { cookie: cookieHeader },
      cache: 'no-store',
    });
    if (res.ok) user = ((await res.json()) as { user: typeof user }).user;
  } catch {
    user = null;
  }
  if (!user) redirect('/login');
  return <AppShell user={user}>{children}</AppShell>;
}
