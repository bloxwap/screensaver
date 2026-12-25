import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Downloads } from '../apps/docs/components/downloads';
import assets from '../config/assets.json' with { type: 'json' };
import { downloadKind, isNativeMacDownload, macInstallationSummary, macPackageDescription, macPackageLabel } from '../apps/docs/lib/releases';
import { asset, canonical, layoutOptions, repository } from '../apps/docs/lib/site';
import { validateBasePath } from './build-site.mjs';
import { createSiteServer } from './serve-site.mjs';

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

test('build-site and serve-site reject protocol-relative base paths and redirects', async (t) => {
  for (const valid of ['', '/screensaver', '/docs/v1.0_beta-2']) {
    assert.equal(validateBasePath(valid), valid);
  }
  for (const invalid of ['/', '//evil.com', '/screensaver/', '/a//b', '/a/../b', 'screensaver', '/foo bar', '/foo\r\nbar', null]) {
    assert.throws(() => validateBasePath(invalid), /NEXT_PUBLIC_BASE_PATH/);
  }
  assert.throws(() => createSiteServer({ root: os.tmpdir(), basePath: '//evil.com' }), /NEXT_PUBLIC_BASE_PATH/);

  const siteRoot = await mkdtemp(path.join(os.tmpdir(), 'screensaver-serve-test-'));
  await mkdir(path.join(siteRoot, 'docs'), { recursive: true });
  await writeFile(path.join(siteRoot, 'index.html'), '<h1>Home</h1>');
  await writeFile(path.join(siteRoot, 'docs/index.html'), '<h1>Docs</h1>');
  const server = createSiteServer({ root: siteRoot, basePath: '' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(siteRoot, { recursive: true, force: true });
  });

  const rawRequest = (target) => new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    const chunks = [];
    socket.on('error', reject);
    socket.on('connect', () => socket.write(`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`));
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const [head] = text.split('\r\n\r\n');
      const [statusLine, ...headerLines] = head.split('\r\n');
      const headers = Object.fromEntries(headerLines.map((line) => {
        const idx = line.indexOf(':');
        return [line.slice(0, idx).toLowerCase(), line.slice(idx + 1).trim()];
      }));
      resolve({ statusLine, headers });
    });
  });

  const redirect = await rawRequest('/docs');
  assert.match(redirect.statusLine, /308/);
  assert.equal(redirect.headers.location, '/docs/');

  const ok = await rawRequest('/docs/');
  assert.match(ok.statusLine, /200/);

  for (const target of ['//docs', 'http://localhost//docs', '/%2fdocs', '/\\docs']) {
    const res = await rawRequest(target);
    assert.match(res.statusLine, /400/, `expected 400 for ${target}, got ${res.statusLine}`);
    assert.equal(res.headers.location, undefined);
  }
});

test('apps/docs hig-subset.css defines every HIG component class used by the docs site', async () => {
  const subset = await readFile(new URL('../apps/docs/app/hig-subset.css', import.meta.url), 'utf8');
  for (const cls of ['.hig-button', '.hig-link', '.hig-surface', '.hig-alert', '.hig-empty-state', '.hig-empty-state-icon', '.hig-sr-only']) {
    assert.ok(subset.includes(cls), `apps/docs/app/hig-subset.css is missing ${cls}`);
  }
});

test('src/bloxwap/provenance.json SHA-256 hashes match every checked-in design asset', async () => {
  const provenance = JSON.parse(await readFile(new URL('../src/bloxwap/provenance.json', import.meta.url), 'utf8'));
  assert.ok(Array.isArray(provenance.files) && provenance.files.length > 0);
  for (const entry of provenance.files) {
    const content = await readFile(new URL(`../${entry.destination}`, import.meta.url));
    const actual = createHash('sha256').update(content).digest('hex');
    assert.equal(actual, entry.sha256, `provenance SHA-256 mismatch for ${entry.destination}`);
  }
});

test('apps/docs release helpers tolerate null and malformed inputs without throwing TypeError', () => {
  assert.equal(downloadKind(null), 'application');
  assert.equal(downloadKind(undefined), 'application');
  assert.equal(isNativeMacDownload(null), false);
  assert.equal(isNativeMacDownload(undefined), false);
  assert.equal(macInstallationSummary(null), null);
  assert.equal(macInstallationSummary(undefined), null);
  assert.equal(macInstallationSummary([null, { platform: 'macos', kind: 'screensaver' }]), 'Mac downloads install a native .saver in your system screen saver settings.');
});
