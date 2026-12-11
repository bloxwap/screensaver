import type { Metadata } from 'next';
import Link from 'next/link';
import { HomeLayout } from '@/components/home-layout';
import { SiteFooter } from '@/components/site-footer';
import { asset } from '@/lib/site';

export const metadata: Metadata = {
  title: 'Page not found',
  robots: { index: false },
  alternates: { canonical: null },
  openGraph: null,
  twitter: null,
};

export default function NotFound() {
  return <HomeLayout>
    <main id="main-content" className="not-found" tabIndex={-1}>
      <p className="eyebrow">404 / Screensaver</p>
      <h1>Page not found</h1>
      <p>This page may have moved. Head to the documentation or use one of the links below.</p>
      <Link className="hig-button" data-intent="primary" href="/docs/">Open documentation</Link>
      <nav className="not-found-links" aria-label="Helpful links">
        <Link href="/">Home</Link>
        <Link href="/docs/">Documentation</Link>
        <a href={asset('/llms.txt')}>llms.txt</a>
        <a href={asset('/sitemap.xml')}>Sitemap</a>
      </nav>
    </main>
    <SiteFooter />
  </HomeLayout>;
}
