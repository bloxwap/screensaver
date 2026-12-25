import { expect, test, type Page } from '@playwright/test';

const assets = [
  { symbol: 'BTC', name: 'Bitcoin', slug: 'bitcoin', price: 67001.5 },
  { symbol: 'SOL', name: 'Solana', slug: 'solana', price: 154.25 },
  { symbol: 'ETH', name: 'Ethereum', slug: 'ethereum', price: 3412.75 },
  { symbol: 'HYPE', name: 'Hyperliquid', slug: 'hyperliquid', price: 38.45 },
] as const;

type Download = { asset: string; platform: string; arch: string; format: string; filename: string; url: string; size: number; sha256: string; signed: boolean; kind?: 'application' | 'screensaver' };
type Manifest = { schemaVersion: number; version: string | null; channel: string; downloads: Download[] };

async function mockPreview(page: Page, symbol: string, price: number) {
  const socketSubscriptions: string[][] = [];
  const allSubscriptions: string[] = [];
  await page.route('https://api.hyperliquid.xyz/info', (route) => route.fulfill({ json: [] }));
  await page.routeWebSocket('wss://api.hyperliquid.xyz/ws', (socket) => {
    const current: string[] = [];
    socketSubscriptions.push(current);
    socket.onMessage((raw) => {
      const message = JSON.parse(String(raw));
      if (message.method === 'ping') { socket.send(JSON.stringify({ channel: 'pong' })); return; }
      if (message.method !== 'subscribe') return;
      const key = `${message.subscription.type}:${message.subscription.coin}`;
      current.push(key);
      allSubscriptions.push(key);
      socket.send(JSON.stringify({ channel: 'subscriptionResponse', data: message }));
      if (message.subscription.type === 'l2Book') socket.send(JSON.stringify({ channel: 'l2Book', data: {
        coin: symbol, time: Date.now(), levels: [[{ px: String(price - 0.01), sz: '1', n: 1 }], [{ px: String(price + 0.01), sz: '1', n: 1 }]],
      } }));
    });
  });
  return {
    allSubscriptions,
    socketSubscriptions,
    get activeSubscriptions() {
      return socketSubscriptions.at(-1) ?? [];
    },
  };
}

async function expectControlTargets(page: Page, selector: string) {
  const failures = await page.locator(selector).evaluateAll((elements) => {
    const minimum = matchMedia('(pointer: coarse)').matches ? 48 : 44;
    return elements.flatMap((element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      if (!rect.width || !rect.height || style.display === 'none' || style.visibility === 'hidden') return [];
      if (rect.width >= minimum && rect.height >= minimum) return [];
      return [{
        label: element.getAttribute('aria-label') || element.textContent?.trim().replace(/\s+/g, ' ').slice(0, 60),
        width: Math.round(rect.width), height: Math.round(rect.height), minimum,
      }];
    });
  });
  expect(failures).toEqual([]);
}

test('homepage presents four assets and three operating systems without starting market streams', async ({ page, baseURL }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const marketRequests: string[] = [];
  page.on('request', (request) => { if (request.url().includes('api.hyperliquid.xyz')) marketRequests.push(request.url()); });
  page.on('websocket', (socket) => marketRequests.push(socket.url()));
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const response = await page.goto('./');
  expect(response?.status()).toBe(200);
  const table = page.getByRole('table', { name: 'Screensaver downloads by asset and operating system' });
  await expect(table).toBeVisible();
  await expect(table.locator('tbody tr')).toHaveCount(4);
  for (const os of ['Mac', 'Windows', 'Linux']) await expect(table.getByRole('columnheader', { name: os, exact: true })).toHaveCount(1);
  expect(await table.locator('tbody tr').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-asset')))).toEqual(assets.map((asset) => asset.symbol));
  for (const asset of assets) {
    const row = table.locator(`tr[data-asset="${asset.symbol}"]`);
    await expect(row.getByRole('rowheader')).toContainText(asset.name);
    await expect(row.getByRole('link', { name: `Preview ${asset.name} screensaver` })).toHaveAttribute('href', new URL(`preview/?asset=${asset.symbol}`, baseURL).pathname + `?asset=${asset.symbol}`);
    for (const os of ['Mac', 'Windows', 'Linux']) await expect(row.locator(`td[data-label="${os}"]`)).toBeVisible();
    await row.locator('img').scrollIntoViewIfNeeded();
    await expect.poll(() => row.locator('img').evaluate((image) => (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0)).toBe(true);
  }
  await expectControlTargets(page, '#nd-nav a, #nd-nav button, .landing-actions a, .preview-link, .release-meta > a, .downloads-footnote > a, .footer-lockup, .footer-col a, .footer-base a');
  await page.locator('.footer-lockup').scrollIntoViewIfNeeded();
  await expect.poll(() => page.locator('.footer-lockup img').evaluateAll((images) => images.every((image) => (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0))).toBe(true);
  expect(await page.locator('.landing-description').evaluate((element) => getComputedStyle(element).animationName)).toBe('none');
  expect(marketRequests).toEqual([]);
  expect(errors).toEqual([]);
  await page.screenshot({ path: info.outputPath('landing.png'), fullPage: true, animations: 'disabled' });
});

test('skip links move focus to landing and documentation main targets', async ({ page }) => {
  for (const [path, target] of [['./', '#main-content'], ['docs/installation/', '#main-content']] as const) {
    await page.goto(path);
    const skip = page.getByRole('link', { name: 'Skip to main content', exact: true });
    await expect(skip).toHaveAttribute('href', target);
    await skip.focus();
    await expect(skip).toBeFocused();
    await page.keyboard.press('Enter');
    const main = page.locator(target);
    await expect(main).toHaveAttribute('tabindex', '-1');
    await expect(main).toBeFocused();
  }
});

test('every installer link matches the published manifest and absent releases have no placeholder downloads', async ({ page, request }) => {
  const response = await request.get('releases.json');
  expect(response.status()).toBe(200);
  const manifest = await response.json() as Manifest;
  expect(manifest.schemaVersion).toBe(1);
  await page.goto('./');
  const links = page.locator('a[href*="/bloxwap/screensaver/releases/download/"]');
  await expect(links).toHaveCount(manifest.downloads.length);
  const actual = await links.evaluateAll((elements) => elements.map((element) => (element as HTMLAnchorElement).href).sort());
  expect(actual).toEqual(manifest.downloads.map((download) => download.url).sort());
  if (!manifest.downloads.length) {
    await expect(page.locator('.download-unavailable')).toHaveCount(12);
    await expect(page.locator('.release-notice')).toContainText('Desktop builds are on the way');
    return;
  }
  expect(manifest.version).toBeTruthy();
  const columns: Record<string, string> = { macos: 'Mac', windows: 'Windows', linux: 'Linux' };
  for (const download of manifest.downloads) {
    expect(download.size).toBeGreaterThan(0);
    expect(download.sha256).toMatch(/^[a-f\d]{64}$/i);
    expect(download.url).toMatch(/^https:\/\/github\.com\/bloxwap\/screensaver\/releases\/download\//);
    const cell = page.locator(`tr[data-asset="${download.asset}"] td[data-label="${columns[download.platform]}"]`);
    const link = cell.locator(`a[href=${JSON.stringify(download.url)}]`);
    await expect(link).toHaveCount(1);
    const accessibleName = await link.getAttribute('aria-label');
    expect(accessibleName).toContain(assets.find((asset) => asset.symbol === download.asset)!.name);
    expect(accessibleName).toContain(columns[download.platform]);
    if (download.platform === 'macos') {
      // Historical manifests did not identify kind. Those artifacts remain apps;
      // the website may claim a native saver only for an explicit saver entry.
      expect(accessibleName).toContain(download.kind === 'screensaver' ? 'native screen saver (.saver)' : 'desktop app');
      expect(accessibleName).not.toContain(download.kind === 'screensaver' ? 'desktop app' : 'native screen saver');
      const packageDetails = download.format === 'dmg' ? link.locator('..').locator('.download-file') : link;
      await expect(packageDetails).toContainText(download.kind === 'screensaver' ? '.saver' : 'App');
    }
  }
  if (manifest.downloads.some((download) => download.platform !== 'linux' && !download.signed)) {
    await expect(page.locator('.release-notice')).toContainText('unsigned');
  }
});

test('other format disclosures expose asset and platform accessible names', async ({ page }) => {
  await page.goto('./');
  const summaries = page.locator('.download-formats > summary');
  test.skip(await summaries.count() === 0, 'The current release manifest has no additional formats');
  for (const summary of await summaries.all()) {
    const platform = await summary.locator('xpath=ancestor::td[1]').getAttribute('data-label');
    const symbol = await summary.locator('xpath=ancestor::tr[1]').getAttribute('data-asset');
    const asset = assets.find((candidate) => candidate.symbol === symbol)!;
    await expect(summary).toHaveAccessibleName(`Other formats for ${asset.name} on ${platform}`);
  }
});

test('asset and platform deep links focus and identify their targets', async ({ page }) => {
  for (const platform of ['macos', 'windows', 'linux']) {
    await page.goto(`./?platform=${platform}#solana`);
    const row = page.locator('tr#solana');
    await expect(row).toBeFocused();
    await expect(row).toHaveCSS('outline-style', 'solid');
    await expect(page.locator('[data-platform-target="true"]')).toHaveCount(5);
    await expect(page.locator(`[data-platform="${platform}"][data-platform-target="true"]`)).toHaveCount(5);
  }
  await page.goto('./?platform=invalid#solana');
  await expect(page.locator('[data-platform-target="true"]')).toHaveCount(0);
});

test('download cards fit narrow screens and keep preview links keyboard accessible', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 740 });
    await page.goto('./');
    for (const asset of assets) {
      const row = page.locator(`tr[data-asset="${asset.symbol}"]`);
      await row.scrollIntoViewIfNeeded();
      const bounds = await row.boundingBox();
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
      const preview = row.getByRole('link', { name: `Preview ${asset.name} screensaver` });
      await preview.focus();
      await expect(preview).toBeFocused();
      await expect(preview).toBeVisible();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    // Capture the fixed mobile navigation in its initial position after scrolling
    // through each card for the keyboard checks above.
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    await page.screenshot({ path: info.outputPath(`landing-${width}.png`), fullPage: true, animations: 'disabled' });
  }
});

for (const asset of assets) {
  test(`${asset.symbol} direct preview loads, reloads, and returns to downloads`, async ({ page, baseURL }, info) => {
    const feed = await mockPreview(page, asset.symbol, asset.price);
    const response = await page.goto(`preview/?asset=${asset.symbol}`);
    expect(response?.status()).toBe(200);
    await expect(page.getByTestId('price')).toHaveAttribute('aria-label', `${asset.name} ${asset.price.toFixed(2)} US dollars`);
    await expect(page.getByRole('link', { name: `Open ${asset.name} on Bloxwap`, exact: true })).toHaveAttribute('href', `https://bloxwap.app/trade/${asset.symbol}`);
    await expect.poll(() => feed.activeSubscriptions).toEqual([`l2Book:${asset.symbol}`]);
    expect(feed.allSubscriptions.every((entry) => entry === `l2Book:${asset.symbol}`)).toBe(true);
    expect(feed.socketSubscriptions.every((entries) => entries.length <= 1)).toBe(true);
    if (asset.symbol === 'BTC') await page.screenshot({ path: info.outputPath('preview-btc.png'), fullPage: true, animations: 'disabled' });
    await page.reload();
    await expect(page).toHaveTitle(`Bloxwap Screensaver · ${asset.name}`);
    await expect(page.getByTestId('price')).toHaveAttribute('aria-label', `${asset.name} ${asset.price.toFixed(2)} US dollars`);
    const back = page.getByRole('link', { name: 'Back to screensaver downloads' });
    const returnUrl = `${baseURL}#${asset.slug}`;
    await expect(back).toHaveAttribute('href', returnUrl);
    await back.click();
    await expect(page).toHaveURL(returnUrl);
    const row = page.locator(`tr#${asset.slug}`);
    await expect(row).toHaveAttribute('tabindex', '-1');
    await expect(row).toBeFocused();
    await expect(row).toHaveCSS('outline-style', 'solid');
    await expect(page.getByRole('table', { name: 'Screensaver downloads by asset and operating system' })).toBeVisible();
  });
}

test('installation docs support direct navigation, accessible controls, and static search', async ({ page, request }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  // Isolate clipboard verification per page so parallel workers and host pasteboard activity cannot interfere.
  await page.addInitScript(() => {
    let copied = '';
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => { copied = String(text); },
        readText: async () => copied,
      },
    });
  });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const response = await page.goto('docs/installation/');
    expect(response?.status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(/install/i);
    await expectControlTargets(page, '#nd-subnav a, #nd-subnav button, #nd-sidebar a, #nd-sidebar button, #nd-toc a, #nd-page .group\\/heading button, #nd-page figure.shiki button[aria-live], #nd-page .edit-on-github, #nd-page .page-nav > a');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`docs-${width}.png`), fullPage: true, animations: 'disabled' });
  }

  const copy = page.getByRole('button', { name: 'Copy Text', exact: true }).first();
  await copy.scrollIntoViewIfNeeded();
  await copy.click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('chmod +x ./bloxwap-screensaver.AppImage\n./bloxwap-screensaver.AppImage');
  await page.locator('[data-search-full]:visible, [data-search=""]:visible').first().click();
  const searchInput = page.getByRole('combobox', { name: 'Search' });
  await expect(searchInput).toBeFocused();
  await searchInput.fill('installation');
  await expect(page.getByRole('listbox')).toContainText('Installation');
  await expectControlTargets(page, '.search-header input, .search-header button, #fd-search-list [role="option"]');
  await page.screenshot({ path: info.outputPath('docs-search.png'), fullPage: true, animations: 'disabled' });
  await page.keyboard.press('Escape');
  await expect(searchInput).toHaveCount(0);

  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toContainText(/install/i);
  const search = await request.get('search.json');
  expect(search.status()).toBe(200);
  expect((await search.text()).toLowerCase()).toContain('install');
});

test('reduced transparency removes blur from docs chrome and search', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Chromium CDP exposes reduced-transparency emulation');
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] });
  await page.goto('./');
  expect(await page.evaluate(() => matchMedia('(prefers-reduced-transparency: reduce)').matches)).toBe(true);
  const header = page.locator('#nd-nav > .backdrop-blur-lg');
  await expect(header).toHaveCSS('backdrop-filter', 'none');
  expect(await header.evaluate((element) => {
    const reference = document.createElement('div');
    reference.style.background = 'var(--hig-background)';
    document.body.append(reference);
    const background = getComputedStyle(reference).backgroundColor;
    reference.remove();
    return getComputedStyle(element).backgroundColor === background;
  })).toBe(true);
  await page.locator('[data-search-full]:visible, [data-search=""]:visible').first().click();
  await expect(page.locator('.search-overlay')).toHaveCSS('backdrop-filter', 'none');
  await page.keyboard.press('Escape');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('docs/installation/');
  await expect(page.locator('#nd-subnav')).toHaveCSS('backdrop-filter', 'none');
  await expect(page.locator('[data-toc-popover] > header')).toHaveCSS('backdrop-filter', 'none');
  await page.locator('#nd-subnav button').last().click();
  const sidebarOverlay = page.locator('.backdrop-blur-xs:visible');
  await expect(sidebarOverlay).toHaveCSS('backdrop-filter', 'none');
  expect(await sidebarOverlay.evaluate((element) => getComputedStyle(element).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
});

test('forced colors preserve download targets and search selection at mobile width', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Chromium exposes forced-colors emulation');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
  await page.goto('./?platform=macos#bitcoin');
  const row = page.locator('tr#bitcoin');
  await expect(row).toBeFocused();
  await expect(row).toHaveCSS('outline-style', 'solid');
  await expect(page.locator('td[data-platform-target="true"]').first()).toHaveCSS('outline-style', 'solid');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  await page.locator('[data-search-full]:visible, [data-search=""]:visible').first().click();
  const search = page.getByRole('combobox', { name: 'Search' });
  await search.fill('installation');
  const selected = page.locator('#fd-search-list [role="option"][aria-selected="true"]').first();
  await expect(selected).toBeVisible();
  await expect(selected).toHaveCSS('outline-style', 'solid');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('landing and docs reflow at 390px with 200 percent text and reduced motion', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [name, path] of [['landing', './'], ['docs', 'docs/installation/']]) {
    await page.goto(path);
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior)).toBe('auto');
    await page.screenshot({ path: info.outputPath(`${name}-390-text200.png`), animations: 'disabled' });
  }
});

test.describe('preview service-worker isolation', () => {
  test.use({ serviceWorkers: 'allow' });

  test('the installed preview cannot control the homepage or documentation', async ({ page, baseURL, request }) => {
    await mockPreview(page, 'SOL', 154.25);
    for (const asset of assets) {
      const response = await request.get(`preview/manifest-${asset.symbol.toLowerCase()}.webmanifest`);
      expect(response.status()).toBe(200);
      const manifest = await response.json();
      expect(manifest.scope).toBe('./');
      expect(manifest.start_url).toBe(`./?asset=${asset.symbol}`);
      expect(manifest.name).toContain(asset.name);
    }
    await page.goto('preview/?asset=SOL');
    const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
    expect(scope).toBe(new URL('preview/', baseURL).href);
    await page.reload();
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await page.goto('./');
    expect(await page.evaluate(() => navigator.serviceWorker.controller)).toBeNull();
    await page.goto('docs/');
    expect(await page.evaluate(() => navigator.serviceWorker.controller)).toBeNull();
  });
});
