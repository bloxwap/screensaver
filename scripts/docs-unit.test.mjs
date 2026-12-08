import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Downloads } from '../apps/docs/components/downloads';
import { downloadKind, isNativeMacDownload, macInstallationSummary, macPackageDescription, macPackageLabel } from '../apps/docs/lib/releases';
import { asset, canonical, layoutOptions, repository } from '../apps/docs/lib/site';

const screenAsset = { symbol: 'BTC', name: 'Bitcoin', slug: 'bitcoin', tradeUrl: 'https://bloxwap.app/trade/BTC', icon: 'btc.svg' };
const sha256 = 'a'.repeat(64);

function download(overrides = {}) {
  return {
    asset: 'BTC', platform: 'macos', arch: 'arm64', format: 'dmg', filename: 'bitcoin.dmg',
    url: 'https://github.com/bloxwap/screensaver/releases/download/v1.0.0/bitcoin.dmg',
    size: 5 * 1024 * 1024, sha256, signed: true, kind: 'screensaver', ...overrides,
  };
}

function manifest(overrides = {}) {
  return { schemaVersion: 1, version: '1.0.0', tag: 'v1.0.0', publishedAt: null, releaseUrl: null, channel: 'stable', downloads: [], ...overrides };
}

function renderDownloads(value) {
  return renderToStaticMarkup(createElement(Downloads, { assets: [screenAsset], manifest: value }));
}

test('site helpers build asset, canonical, and navigation values', () => {
  assert.equal(asset('/docs/'), `${process.env.NEXT_PUBLIC_BASE_PATH ?? ''}/docs/`);
  assert.equal(canonical('/docs/'), `https://bloxwap.github.io${asset('/docs/')}`);
  const options = layoutOptions();
  assert.equal(options.githubUrl, repository);
  assert.deepEqual(options.themeSwitch, { enabled: false });
  assert.equal(options.nav.url, '/');
  assert.equal(options.links[0].url, '/docs/');
  assert.match(renderToStaticMarkup(options.nav.title), /Screensaver/);
});

test('release helpers distinguish native savers, legacy apps, and mixed catalogs', () => {
  const native = { platform: 'macos', kind: 'screensaver' };
  const legacy = { platform: 'macos' };
  const windows = { platform: 'windows', kind: 'screensaver' };
  assert.equal(downloadKind(native), 'screensaver');
  assert.equal(downloadKind(legacy), 'application');
  assert.equal(isNativeMacDownload(native), true);
  assert.equal(isNativeMacDownload(legacy), false);
  assert.equal(isNativeMacDownload(windows), false);
  assert.equal(macPackageLabel(native), '.saver');
  assert.equal(macPackageLabel(legacy), 'App');
  assert.equal(macPackageDescription(native), 'native screen saver (.saver)');
  assert.equal(macPackageDescription(legacy), 'desktop app');
  assert.equal(macInstallationSummary([]), null);
  assert.equal(macInstallationSummary([windows]), null);
  assert.equal(macInstallationSummary([legacy]), 'The current Mac downloads contain desktop apps.');
  assert.match(macInstallationSummary([native]), /native \.saver/);
  assert.match(macInstallationSummary([native, legacy]), /Downloads marked App/);
});

test('downloads renders unavailable states and rejects unsafe or malformed releases', () => {
  const invalid = [
    download({ url: 'not a URL' }),
    download({ url: 'https://example.com/bloxwap/screensaver/releases/download/v1/file.dmg' }),
    download({ url: 'https://github.com/bloxwap/screensaver/other/file.dmg' }),
    download({ size: 0 }),
    download({ size: Number.NaN }),
    download({ sha256: 'invalid' }),
  ];
  const html = renderDownloads(manifest({ version: null, downloads: invalid }));
  assert.match(html, /Browser previews are ready to try/);
  assert.match(html, /Desktop builds are on the way/);
  assert.match(html, /Coming soon/);
  assert.doesNotMatch(html, /Release notes/);
});

test('downloads renders signed installers, other formats, release metadata, and architecture gaps', () => {
  const downloads = [
    download(),
    download({ format: 'zip', filename: 'bitcoin.zip', size: 20 * 1024 * 1024 }),
    download({ platform: 'windows', arch: 'x64', format: 'exe', kind: 'application', signed: false }),
    download({ platform: 'linux', arch: 'x64', format: 'AppImage', kind: 'application' }),
    download({ platform: 'linux', arch: 'arm64', format: 'deb', filename: 'bitcoin-arm64.deb', kind: 'application' }),
  ];
  const html = renderDownloads(manifest({ channel: 'preview', downloads }));
  assert.match(html, /v1\.0\.0/);
  assert.match(html, /Preview release/);
  assert.match(html, /unsigned/);
  assert.match(html, /Intel coming soon/);
  assert.match(html, /Other formats/);
  assert.match(html, /5\.0 MB/);
  assert.match(html, /20 MB/);
  assert.match(html, /AppImage/);
  assert.match(html, /DEB/);
  assert.match(html, /ARM64/);
  assert.match(html, new RegExp(`${repository}/releases`));

  // Stable signed release with Intel Mac + releaseUrl covers remaining metadata branches.
  const stableHtml = renderDownloads(manifest({
    channel: 'stable',
    releaseUrl: 'https://github.com/bloxwap/screensaver/releases/tag/v1.0.0',
    downloads: [
      download({ arch: 'arm64', signed: true }),
      download({ arch: 'x64', filename: 'bitcoin-x64.dmg', signed: true }),
    ],
  }));
  assert.match(stableHtml, /Release notes/);
  assert.match(stableHtml, /Intel/);
  assert.doesNotMatch(stableHtml, /Preview release/);
  assert.doesNotMatch(stableHtml, /unsigned/);
});
