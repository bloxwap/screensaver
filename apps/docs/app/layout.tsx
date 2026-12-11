import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { BloxwapSans } from '@bloxwap/font/sans';
import { BloxwapMono } from '@bloxwap/font/mono';
import { Provider } from '@/components/provider';
import { asset, canonical } from '@/lib/site';
import './global.css';

const defaultTitle = 'Bloxwap Screensaver — Live market screensavers';
const description = 'Live Bitcoin, Solana, Ethereum, and Hyperliquid screensavers for Mac, Windows, and Linux. Pick an asset, download your edition, or preview it in your browser.';

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#0a0a0a',
  colorScheme: 'dark',
};

export const metadata: Metadata = {
  metadataBase: new URL(canonical('/')),
  title: { default: defaultTitle, template: '%s · Bloxwap Screensaver' },
  description,
  alternates: { canonical: canonical('/') },
  icons: { icon: [{ url: asset('/icon.svg'), type: 'image/svg+xml' }] },
  openGraph: {
    title: defaultTitle,
    description,
    siteName: 'Bloxwap Screensaver',
    type: 'website',
    locale: 'en_US',
    url: canonical('/'),
    images: [{ url: canonical('/icon-512.png'), width: 512, height: 512, alt: 'Bloxwap Screensaver' }],
  },
  twitter: {
    card: 'summary_large_image',
    site: '@bloxwap',
    title: defaultTitle,
    description,
    images: [canonical('/icon-512.png')],
  },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en" dir="ltr" className={`${BloxwapSans.variable} ${BloxwapMono.variable} dark`} style={{ colorScheme: 'dark' }} suppressHydrationWarning>
    <body className="flex min-h-screen flex-col antialiased">
      <a className="skip-link" href="#main-content">Skip to main content</a>
      <Provider>{children}</Provider>
    </body>
  </html>;
}
