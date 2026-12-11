import { DocsBody, DocsDescription, DocsPage, DocsTitle, EditOnGitHub } from 'fumadocs-ui/layouts/docs/page';
import { notFound } from 'next/navigation';
import { SiteFooter } from '@/components/site-footer';
import { source } from '@/lib/source';
import { getMDXComponents } from '@/mdx-components';
import { canonical, repository } from '@/lib/site';

export const dynamicParams = false;
export function generateStaticParams() { return source.generateParams(); }

export async function generateMetadata({ params }: { params: Promise<{ slug?: string[] }> }) {
  const page = source.getPage((await params).slug);
  if (!page) return {};
  const url = canonical(`${page.url.replace(/\/$/, '')}/`);
  const pageTitle = `${page.data.title} · Bloxwap Screensaver`;
  return {
    title: page.data.title,
    description: page.data.description,
    alternates: { canonical: url },
    openGraph: {
      title: pageTitle,
      description: page.data.description,
      url,
      siteName: 'Bloxwap Screensaver',
      type: 'website',
      locale: 'en_US',
      images: [{ url: canonical('/icon-512.png'), width: 512, height: 512, alt: 'Bloxwap Screensaver' }],
    },
    twitter: {
      card: 'summary_large_image',
      site: '@bloxwap',
      title: pageTitle,
      description: page.data.description,
      images: [canonical('/icon-512.png')],
    },
  };
}

export default async function Page({ params }: { params: Promise<{ slug?: string[] }> }) {
  const page = source.getPage((await params).slug);
  if (!page) notFound();
  const Content = page.data.body;
  return <DocsPage toc={page.data.toc} full={page.data.full} footer={{ className: 'page-nav', children: <SiteFooter /> }}>
    <DocsTitle id="main-content" tabIndex={-1}>{page.data.title}</DocsTitle>
    <DocsDescription>{page.data.description}</DocsDescription>
    <DocsBody><Content components={getMDXComponents()} /></DocsBody>
    <EditOnGitHub className="edit-on-github" href={`${repository}/edit/main/apps/docs/content/docs/${page.path}`} />
  </DocsPage>;
}
