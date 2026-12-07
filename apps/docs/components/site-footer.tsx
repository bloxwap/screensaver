import { asset, repository } from '@/lib/site';

/** Link columns match the shared Bloxwap open-source site footer (font, smart-rpc, bloxwap.github.io). */
const COLUMNS: [string, [string, string][]][] = [
  ['Product', [['Home', 'https://bloxwap.com'], ['Web', 'https://bloxwap.app'], ['Pro', 'https://bloxwap.pro'], ['App', 'https://bloxwap.com/#app']]],
  ['Social', [['X', 'https://x.com/bloxwap'], ['Telegram', 'https://t.me/bloxwap'], ['Discord', 'https://discord.com/invite/cEfkcg6JHT'], ['Reddit', 'https://www.reddit.com/r/Bloxwap/']]],
  ['Open source', [
    ['Font', 'https://bloxwap.github.io/font/'],
    ['Chart SDK', 'https://bloxwap.github.io/chart/'],
    ['Hyperliquid SDK', 'https://bloxwap.github.io/hyperliquid/'],
    ['Smart RPC', 'https://bloxwap.github.io/smart-rpc/'],
    ['SFX', 'https://bloxwap.github.io/sfx/'],
    ['GitHub', 'https://github.com/bloxwap'],
  ]],
];

/** The Bloxwap site footer: brand lockup, three link columns, and the legal row. */
export function SiteFooter() {
  return <footer className="site-footer">
    <div className="footer-grid">
      <div className="footer-brand">
        <a className="footer-lockup" href="https://bloxwap.github.io/" aria-label="Bloxwap on GitHub">
          {/* Supplied Bloxwap artwork (brand/marks); the marks are never redrawn. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={asset('/logos/bloxwap-icon-green.svg')} alt="" width={36} height={36} className="footer-icon" decoding="async" />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={asset('/logos/bloxwap-wordmark-white-greenx.svg')} alt="" width={117} height={32} className="footer-wordmark" decoding="async" />
        </a>
        <p>The easiest way to trade.</p>
      </div>
      {COLUMNS.map(([title, links]) => <nav className="footer-col" key={title} aria-label={title}>
        <h2>{title}</h2>
        {links.map(([label, href]) => <a href={href} key={label}>{label}</a>)}
      </nav>)}
    </div>
    <div className="footer-base">
      <span>© {new Date().getFullYear()} Bloxwap, Inc.</span>
      <nav className="footer-legal" aria-label="Legal">
        <a href="https://bloxwap.com/docs/terms">Terms</a>
        <span aria-hidden="true">•</span>
        <a href="https://bloxwap.github.io/privacy/">Privacy</a>
        <span aria-hidden="true">•</span>
        <a href={repository}>Source</a>
      </nav>
    </div>
  </footer>;
}
