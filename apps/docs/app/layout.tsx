import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import localFont from 'next/font/local';
import { Provider } from '@/components/provider';
import { asset, canonical } from '@/lib/site';
import './global.css';

const BloxwapSans = localFont({
  src: [{ path: '../../../public/brand/BloxwapSans-Variable.latin.woff2', weight: '100 900' }],
  variable: '--font-bloxwap-sans',
  display: 'swap',
  adjustFontFallback: false,
  fallback: ['Bloxwap Sans Other', 'ui-rounded', 'system-ui', 'sans-serif'],
});

const BloxwapMono = localFont({
  src: [{ path: '../../../public/brand/BloxwapMono-Variable.latin.woff2', weight: '100 900' }],
  variable: '--font-bloxwap-mono',
  display: 'swap',
  adjustFontFallback: false,
  fallback: ['ui-monospace', 'monospace'],
});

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
  icons: { icon: [{ url: asset('/logos/bloxwap-icon-green.svg'), type: 'image/svg+xml' }] },
  openGraph: {
    title: defaultTitle,
    description,
    siteName: 'Bloxwap Screensaver',
    type: 'website',
    locale: 'en_US',
    url: canonical('/'),
    images: [{ url: canonical('/og.png'), width: 1200, height: 630, alt: 'Bloxwap Screensaver' }],
  },
  twitter: {
    card: 'summary_large_image',
    site: '@bloxwap',
    title: defaultTitle,
    description,
    images: [canonical('/og.png')],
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
