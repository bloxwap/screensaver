import Link from 'next/link';
import { repository } from '@/lib/site';

export default function NotFound() {
  return <main className="not-found">
    <p className="eyebrow">404 · Screensaver</p>
    <h1>Page not found</h1>
    <p>This page may have moved.</p>
    <Link className="hig-button" data-intent="primary" href="/">Back to downloads</Link>
    <nav className="not-found-links" aria-label="Helpful links">
      <Link href="/#downloads">Downloads</Link>
      <Link href="/docs/">Documentation</Link>
      <a href={repository}>GitHub</a>
    </nav>
  </main>;
}
