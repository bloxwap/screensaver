import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Downloads } from '../apps/docs/components/downloads';
import assets from '../config/assets.json' with { type: 'json' };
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

function renderDownloads(value, catalog = [screenAsset]) {
  return renderToStaticMarkup(createElement(Downloads, { assets: catalog, manifest: value }));
}

function assetRow(html, symbol) {
  const needle = `data-asset="${symbol}"`;
  const attr = html.indexOf(needle);
  const start = attr === -1 ? -1 : html.lastIndexOf('<tr', attr);
  const end = attr === -1 ? -1 : html.indexOf('</tr>', attr);
  assert.ok(start !== -1 && end !== -1, `${symbol} download row is rendered`);
  return html.slice(start, end + 5);
}

function downloadNames(html) {
  return [...html.matchAll(/<a\b[^>]*aria-label="([^"]*)"/g)]
    .map((match) => match[1]).filter((label) => label.startsWith('Download '));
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

test('downloads distinguishes legacy Mac apps, native .saver bundles, and mixed releases', () => {
  const macDownload = (symbol, format, kind) => {
    const filename = `Bloxwap-${symbol}-Screensaver-0.2.0-macos-arm64.${format}`;
    return {
      asset: symbol, platform: 'macos', arch: 'arm64', format, filename,
      url: `https://github.com/bloxwap/screensaver/releases/download/v0.2.0-preview.1/${filename}`,
      size: 10 * 1024 * 1024, sha256, signed: false,
      ...(kind === undefined ? {} : { kind }),
    };
  };
  const renderCatalog = (downloads) => renderDownloads(manifest({
    version: '0.2.0-preview.1',
    tag: 'v0.2.0-preview.1',
    publishedAt: '2026-10-24T00:00:00Z',
    channel: 'preview',
    releaseUrl: 'https://github.com/bloxwap/screensaver/releases/tag/v0.2.0-preview.1',
    downloads,
  }), assets);

  // Legacy Mac downloads (omitted kind) remain labeled as apps even when filenames say Screensaver.
  const legacyHtml = renderCatalog([macDownload('BTC', 'dmg'), macDownload('BTC', 'zip')]);
  const legacyRow = assetRow(legacyHtml, 'BTC');
  const legacyLabels = downloadNames(legacyRow);
  assert.equal(legacyLabels.length, 2);
  assert.ok(legacyLabels.every((label) => label.includes('desktop app') && !label.includes('native screen saver')));
  assert.match(legacyRow, /App · DMG/);
  assert.match(legacyRow, /App · Apple Silicon/i);
  assert.match(legacyHtml, /The current Mac downloads contain desktop apps\./);
  assert.doesNotMatch(legacyHtml, /Mac downloads install a native/);

  // Native Mac downloads identify the .saver package and system installation path.
  const nativeHtml = renderCatalog([macDownload('SOL', 'dmg', 'screensaver'), macDownload('SOL', 'zip', 'screensaver')]);
  const nativeRow = assetRow(nativeHtml, 'SOL');
  const nativeLabels = downloadNames(nativeRow);
  assert.equal(nativeLabels.length, 2);
  assert.ok(nativeLabels.every((label) => label.includes('native screen saver (.saver)')));
  assert.match(nativeRow, /\.saver · DMG/);
  assert.match(nativeRow, /\.saver · Apple Silicon/i);
  assert.match(nativeHtml, /Mac downloads install a native \.saver in your system screen saver settings\./);
  assert.doesNotMatch(nativeRow, /desktop app|App ·/);

  // Mixed releases keep app and native saver instructions attached to the correct asset.
  const mixedHtml = renderCatalog([
    macDownload('BTC', 'dmg', 'application'), macDownload('BTC', 'zip', 'application'),
    macDownload('SOL', 'dmg', 'screensaver'), macDownload('SOL', 'zip', 'screensaver'),
  ]);
  const bitcoin = assetRow(mixedHtml, 'BTC');
  const solana = assetRow(mixedHtml, 'SOL');
  assert.ok(downloadNames(bitcoin).every((label) => label.includes('desktop app')));
  assert.doesNotMatch(bitcoin, /native screen saver|\.saver ·/);
  assert.ok(downloadNames(solana).every((label) => label.includes('native screen saver (.saver)')));
  assert.doesNotMatch(solana, /desktop app|App ·/);
  assert.match(mixedHtml, /Mac downloads marked \.saver use the system screen saver settings\. Downloads marked App are desktop apps\./);
  for (const symbol of ['BTC', 'SOL']) {
    assert.ok(assetRow(mixedHtml, symbol).includes(`/preview/?asset=${symbol}"`), `${symbol} preview link is rendered`);
  }
});
