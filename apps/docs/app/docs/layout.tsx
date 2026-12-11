import { DocsLayout } from 'fumadocs-ui/layouts/docs';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { source } from '@/lib/source';
import { asset, layoutOptions } from '@/lib/site';

export default function Layout({ children }: { children: ReactNode }) {
  const { links: _links, ...options } = layoutOptions();
  return <DocsLayout {...options} tree={source.getPageTree()} sidebar={{
    defaultOpenLevel: 1,
    footer: <div className="docs-sidebar-footer">
      <Link href="/#downloads" className="docs-app-link">Download screensavers <span aria-hidden="true">↓</span></Link>
      <div className="docs-sidebar-links">
        <a href="https://bloxwap.github.io/">Bloxwap</a>
        <a href="https://bloxwap.github.io/privacy/">Privacy</a>
        <a href={asset('/llms.txt')}>llms.txt</a>
      </div>
    </div>,
  }}>{children}</DocsLayout>;
}
