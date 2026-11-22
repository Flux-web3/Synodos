import type { Metadata } from 'next';
import { headers } from 'next/headers';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'SYNODOS', template: '%s · SYNODOS' },
  description:
    'Prediction-market research and paper trading. Paper mode only — no real-money execution.',
  robots: { index: false, follow: false },
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Reading the request header opts every page into dynamic rendering, which Next.js needs in order
  // to apply the per-request CSP nonce generated in proxy.ts.
  await headers();
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
