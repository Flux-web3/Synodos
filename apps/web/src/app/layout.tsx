import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import type { ReactNode } from 'react';
import { PwaRegister } from '@/components/Pwa';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'SYNODOS', template: '%s · SYNODOS' },
  description:
    'Prediction-market research and paper trading. Paper mode only — no real-money execution.',
  robots: { index: false, follow: false },
  manifest: '/manifest.webmanifest',
  icons: {
    icon: [{ url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
    apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180' }],
  },
  appleWebApp: { capable: true, title: 'SYNODOS', statusBarStyle: 'black-translucent' },
};

export const viewport: Viewport = {
  themeColor: '#0f172a',
  width: 'device-width',
  initialScale: 1,
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Reading the request header opts every page into dynamic rendering, which Next.js needs in order
  // to apply the per-request CSP nonce generated in proxy.ts.
  await headers();
  return (
    <html lang="en">
      <body>
        <PwaRegister />
        {children}
      </body>
    </html>
  );
}
