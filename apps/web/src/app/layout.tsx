import type { Metadata, Viewport } from 'next';
import { cookies, headers } from 'next/headers';
import type { ReactNode } from 'react';
import { RouteTitle } from '@/components/RouteTitle';
import { PwaRegister } from '@/components/Pwa';
import { parseTheme, THEME_COOKIE } from '@/lib/theme';
import { pwaEnabled } from '@/lib/pwaFlag';
import './globals.css';

const BASE_METADATA: Metadata = {
  // No metadata title: <RouteTitle /> renders one descriptive <title> per route (WCAG 2.4.2).
  description:
    'Independent prediction-market intelligence and research. Paper mode only — no real-money execution.',
  robots: { index: false, follow: false },
  icons: {
    icon: [{ url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
    apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180' }],
  },
};

// The manifest (installability) is advertised only when the PWA is activated (lib/pwaFlag.ts).
export async function generateMetadata(): Promise<Metadata> {
  return pwaEnabled()
    ? {
        ...BASE_METADATA,
        manifest: '/manifest.webmanifest',
        appleWebApp: { capable: true, title: 'SYNODOS', statusBarStyle: 'black-translucent' },
      }
    : BASE_METADATA;
}

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#ffffff' },
    { media: '(prefers-color-scheme: dark)', color: '#161a20' },
  ],
  width: 'device-width',
  initialScale: 1,
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Reading the request header opts every page into dynamic rendering, which Next.js needs in order
  // to apply the per-request CSP nonce generated in proxy.ts.
  await headers();
  const pwa = pwaEnabled();
  const theme = parseTheme((await cookies()).get(THEME_COOKIE)?.value);
  return (
    <html
      lang="en"
      data-pwa={pwa ? 'on' : 'off'}
      data-theme={theme === 'system' ? undefined : theme}
    >
      <body>
        <PwaRegister enabled={pwa} />
        <RouteTitle />
        {children}
      </body>
    </html>
  );
}
