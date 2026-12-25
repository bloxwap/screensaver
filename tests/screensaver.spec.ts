import { expect, test, type Locator, type Page, type WebSocketRoute } from '@playwright/test';

type MockSubscription = { type: string; coin?: string };
type MockSocketEntry = { socket: WebSocketRoute; subscriptions: MockSubscription[]; closed: boolean };

async function mockMarket(page: Page, options: {
  stale?: boolean; historyFails?: boolean; symbol?: string; price?: number; now?: () => number;
} = {}) {
  const symbol = options.symbol ?? 'BTC';
  const price = options.price ?? 67001.5;
  const now = options.now ?? (() => Date.now());
  const allSubscriptions: MockSubscription[] = [];
  const historySymbols: string[] = [];
  const socketEntries: MockSocketEntry[] = [];
  let socketOpens = 0;
  let socketCloses = 0;
  let lastTimestamp = 0;
  const resolveTimestamp = (time?: number) => {
    if (time !== undefined) {
      lastTimestamp = Math.max(lastTimestamp, time);
      return time;
    }
    const next = Math.max(now(), lastTimestamp + 1);
    lastTimestamp = next;
    return next;
  };
  const sendBookTo = (targets: MockSocketEntry[], nextPrice: number, time?: number, coin = symbol) => {
    const timestamp = resolveTimestamp(time);
    const payload = JSON.stringify({ channel: 'l2Book', data: {
      coin, time: timestamp, levels: [[{ px: String(nextPrice - 0.5), sz: '1', n: 1 }], [{ px: String(nextPrice + 0.5), sz: '1', n: 1 }]],
    } });
    for (const entry of targets) {
      if (!entry.closed) entry.socket.send(payload);
    }
  };
  const sendBook = (nextPrice: number, time?: number, coin = symbol) => {
    sendBookTo(socketEntries, nextPrice, time, coin);
  };
  await page.route('https://api.hyperliquid.xyz/info', async (route) => {
    const request = route.request().postDataJSON();
    if (request.type === 'candleSnapshot') historySymbols.push(request.req.coin);
    if (options.historyFails) { await route.fulfill({ status: 503, body: 'Unavailable' }); return; }
    const current = now();
    await route.fulfill({ json: Array.from({ length: 60 }, (_, i) => ({
      s: symbol, i: '1m', t: current - (61 - i) * 60_000, T: current - (60 - i) * 60_000 - 1,
      o: String(price), h: String(price * 1.002), l: String(price * 0.998), c: String(price * (0.9985 + i * 0.00003 + Math.sin(i * 1.7) * 0.0004)), v: '10', n: 10,
    })) });
  });
  await page.routeWebSocket('wss://api.hyperliquid.xyz/ws', (socket) => {
    const entry: MockSocketEntry = { socket, subscriptions: [], closed: false };
    socketEntries.push(entry);
    socketOpens += 1;
    socket.onClose(() => {
      if (!entry.closed) {
        entry.closed = true;
        socketCloses += 1;
      }
    });
    socket.onMessage((raw) => {
      const message = JSON.parse(String(raw));
      if (message.method === 'ping') { socket.send(JSON.stringify({ channel: 'pong' })); return; }
      if (message.method !== 'subscribe') return;
      entry.subscriptions.push(message.subscription);
      allSubscriptions.push(message.subscription);
      socket.send(JSON.stringify({ channel: 'subscriptionResponse', data: message }));
      if (message.subscription.type === 'l2Book') {
        const initialTime = options.stale ? now() - 60_000 : undefined;
        sendBookTo([entry], price, initialTime);
      }
    });
  });
  return {
    sendBook,
    allSubscriptions,
    historySymbols,
    get activeSubscriptions() {
      const latestOpen = [...socketEntries].reverse().find((entry) => !entry.closed);
      return (latestOpen ?? socketEntries.at(-1))?.subscriptions ?? [];
    },
    get socketSubscriptions() {
      return socketEntries.map((entry) => entry.subscriptions);
    },
    get socketOpens() { return socketOpens; },
    get socketCloses() { return socketCloses; },
    close: () => {
      for (const entry of socketEntries) {
        if (!entry.closed) {
          entry.closed = true;
          socketCloses += 1;
          entry.socket.close();
        }
      }
    },
  };
}

let revealStep = 0;

async function revealControls(page: Page, x = 40, y = 100) {
  await expect(async () => {
    const offset = revealStep++ % 2;
    await page.mouse.move(x + offset, y + offset);
    await expect(page.locator('.display-controls')).toHaveCSS('opacity', '1', { timeout: 2_000 });
  }).toPass({ timeout: 10_000 });
}

async function clickControl(
  page: Page,
  locator: Locator,
  expected: { attr: 'aria-expanded' | 'aria-pressed'; value: 'true' | 'false' },
  x = 40,
  y = 100,
) {
  await expect(async () => {
    if ((await locator.getAttribute(expected.attr, { timeout: 2_000 })) === expected.value) return;
    await revealControls(page, x, y);
    if ((await locator.getAttribute(expected.attr, { timeout: 2_000 })) === expected.value) return;
    await locator.click({ timeout: 4_500 });
    await expect(locator).toHaveAttribute(expected.attr, expected.value, { timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
}

async function mockPlatform(page: Page, userAgent: string, platform: string, maxTouchPoints = 0) {
  await page.addInitScript(({ userAgent, platform, maxTouchPoints }) => {
    Object.defineProperty(navigator, 'userAgent', { get: () => userAgent });
    Object.defineProperty(navigator, 'platform', { get: () => platform });
    Object.defineProperty(navigator, 'maxTouchPoints', { get: () => maxTouchPoints });
  }, { userAgent, platform, maxTouchPoints });
}

async function openInstallDialog(page: Page) {
  await mockMarket(page);
  await page.goto('/');
  await expect(page.getByRole('status')).toContainText('Live');
  await clickControl(page, page.getByRole('button', { name: /Install/ }), { attr: 'aria-expanded', value: 'true' });
  await expect(page.getByRole('dialog')).toBeVisible();
}

test('SDK updates price and chart, QR points to BTC, and install controls work', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const feed = await mockMarket(page);
  await page.goto('/');
  await expect(page.getByTestId('price')).toHaveAttribute('aria-label', 'Bitcoin 67001.50 US dollars');
  await expect(page.getByTestId('header-price')).toHaveAttribute('data-price', '67001.50');
  await expect(page.getByRole('status')).toContainText('Live');
  await expect(page.getByRole('link', { name: 'Open Bitcoin on Bloxwap', exact: true })).toHaveAttribute('href', 'https://bloxwap.app/trade/BTC');
  await expect(page.locator('.qr-copy')).toContainText('The easiest way to trade.');
  await expect(page.locator('.current-marker')).toBeVisible();
  await expect(page.locator('.masthead')).toHaveCSS('opacity', '1');
  await expect(page.locator('.display-controls')).toHaveCSS('opacity', '0');
  expect(await page.getByTestId('price').evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(28);
  feed.sendBook(67025.5);
  await expect(page.getByTestId('price')).toHaveAttribute('aria-label', 'Bitcoin 67025.50 US dollars');
  await expect(page.getByTestId('header-price')).toHaveAttribute('data-price', '67025.50');
  // A delayed network frame cannot move the display backwards.
  feed.sendBook(1, Date.now() - 10_000);
  await expect(page.getByTestId('price')).toHaveAttribute('aria-label', 'Bitcoin 67025.50 US dollars');
  await expect(page.getByTestId('header-price')).toHaveAttribute('data-price', '67025.50');
  await clickControl(page, page.getByRole('button', { name: '1H', exact: true }), { attr: 'aria-pressed', value: 'true' });
  await expect(page.getByRole('region', { name: /last 60 minutes/ })).toBeVisible();
  await expect(page.getByRole('button', { name: '1H', exact: true })).toHaveAttribute('aria-pressed', 'true');
  // Clicking or scrolling controls into view must never shift the screensaver container horizontally.
  expect(await page.evaluate(() => {
    const main = document.querySelector('main.screensaver')!;
    main.scrollLeft = 50;
    document.querySelector('#screensaver-controls button:last-of-type')?.scrollIntoView({ inline: 'end' });
    return main.scrollLeft;
  })).toBe(0);
  const marker = await page.locator('.current-marker').boundingBox();
  const plot = await page.locator('.chart-plot').boundingBox();
  expect(plot!.x).toBe(0);
  expect(marker!.x + marker!.width).toBeCloseTo(plot!.x + plot!.width - 8, 0);
  expect(marker!.y + marker!.height / 2).toBeCloseTo(plot!.y + plot!.height / 2, 0);
  await expect(page.locator('.asset-pill img')).toHaveAttribute('src', /brand\/BTC.svg$/);
  await expect(page.locator('.asset-symbol')).toHaveText('Bitcoin');
  await expect(page.locator('.asset-symbol')).toHaveCSS('border-right-width', '0px');
  expect(await page.locator('.asset-symbol').evaluate(el => getComputedStyle(el, '::after').content)).toContain('•');
  await clickControl(page, page.getByRole('button', { name: 'Live', exact: true }), { attr: 'aria-pressed', value: 'true' });
  await expect(page.getByRole('region', { name: /live view/ })).toBeVisible();
  await clickControl(page, page.getByRole('button', { name: /Install/ }), { attr: 'aria-expanded', value: 'true' });
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.locator('.install-options')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('install.png') });
  await page.getByRole('button', { name: 'Close installation instructions' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const viewport = page.viewportSize()!;
  const qr = await page.locator('.qr-link').boundingBox();
  const qrInset = await page.locator('.qr-block').evaluate(el => ({
    left: parseFloat(getComputedStyle(el).left), bottom: parseFloat(getComputedStyle(el).bottom),
  }));
  expect(qr!.x).toBeCloseTo(qrInset.left, 0);
  expect(qr!.y + qr!.height).toBeCloseTo(viewport.height - qrInset.bottom, 0);
  await expect(page.locator('.qr-code svg path').first()).toHaveAttribute('fill', '#0a0a0a');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.evaluate(async () => {
    await Promise.allSettled((document.querySelector('number-flow-react')?.shadowRoot?.getAnimations() ?? []).map((animation) => animation.finished));
  });
  await page.screenshot({ path: info.outputPath('screensaver.png') });
  expect(errors).toEqual([]);
});

test('QR frame corners are concentric and the pattern stays unclipped at every layout', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await mockMarket(page);
  await page.goto('/');
  for (const viewport of [
    { width: 1440, height: 900 }, { width: 1920, height: 1080 },
    { width: 390, height: 844 }, { width: 320, height: 740 }, { width: 844, height: 390 },
  ]) {
    await page.setViewportSize(viewport);
    const geometry = await page.locator('.qr-link').evaluate((card) => {
      const frame = card.querySelector('.qr-code')!;
      const svg = frame.querySelector('svg')!;
      const foreground = svg.querySelectorAll('path')[1];
      const outer = card.getBoundingClientRect(), inner = frame.getBoundingClientRect();
      const outerRadius = parseFloat(getComputedStyle(card).borderTopLeftRadius);
      const innerRadius = parseFloat(getComputedStyle(frame).borderTopLeftRadius);
      const bounds = foreground.getBBox();
      const moduleSize = svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
      const margin = Math.min(bounds.x, bounds.y, svg.viewBox.baseVal.width - bounds.x - bounds.width, svg.viewBox.baseVal.height - bounds.y - bounds.height);
      // Rounded clipping must stay outside the QR's corner finder patterns.
      const clipRadius = innerRadius - parseFloat(getComputedStyle(frame).borderLeftWidth);
      const cornerDistance = Math.SQRT2 * Math.max(0, clipRadius - parseFloat(getComputedStyle(frame).paddingLeft) - margin * moduleSize);
      return {
        outerX: outer.x + outerRadius, innerX: inner.x + innerRadius,
        outerY: outer.y + outerRadius, innerY: inner.y + innerRadius,
        outerRightX: outer.right - outerRadius, innerRightX: inner.right - innerRadius,
        right: outer.right, bottom: outer.bottom, left: outer.left, top: outer.top,
        width: inner.width, height: inner.height, margin, cornerDistance, clipRadius,
      };
    });
    expect(geometry.outerX).toBeCloseTo(geometry.innerX, 1);
    expect(geometry.outerY).toBeCloseTo(geometry.innerY, 1);
    expect(geometry.outerRightX).toBeCloseTo(geometry.innerRightX, 1);
    expect(geometry.width).toBeCloseTo(geometry.height, 1);
    expect(geometry.margin).toBeGreaterThan(0);
    expect(geometry.cornerDistance).toBeLessThanOrEqual(geometry.clipRadius);
    expect(geometry.left).toBeGreaterThanOrEqual(0);
    expect(geometry.top).toBeGreaterThanOrEqual(0);
    expect(geometry.right).toBeLessThanOrEqual(viewport.width);
    expect(geometry.bottom).toBeLessThanOrEqual(viewport.height);
    await expect(page.locator('.qr-code svg path').first()).toHaveAttribute('fill', '#0a0a0a');
    await expect(page.locator('.qr-code svg path').nth(1)).toHaveAttribute('fill', '#ffffff');
    await page.locator('.qr-code').screenshot({ path: info.outputPath(`qr-${viewport.width}.png`), scale: 'css', animations: 'disabled' });
    await page.locator('.qr-link').screenshot({ path: info.outputPath(`qr-card-${viewport.width}.png`), scale: 'css', animations: 'disabled' });
  }
});

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`price jumps keep the trail attached to the pill with ${reducedMotion} motion`, async ({ page }) => {
    const baseTime = 1_800_000_000_000;
    await page.emulateMedia({ reducedMotion });
    await page.clock.install({ time: baseTime - 60_000 });
    await page.clock.pauseAt(baseTime);
    const feed = await mockMarket(page, { now: () => baseTime });
    await page.route('https://api.hyperliquid.xyz/info', (route) => route.fulfill({ json: [] }));
    await page.addInitScript(() => {
      type Frame = { points: number[][]; pillX: number; pillY: number };
      const host = window as unknown as { __trailFrames: Frame[] };
      host.__trailFrames = [];
      const paths = new WeakMap<CanvasRenderingContext2D, number[][]>();
      const proto = CanvasRenderingContext2D.prototype;
      const { beginPath, moveTo, lineTo, bezierCurveTo, stroke } = proto;
      proto.beginPath = function () { paths.set(this, []); beginPath.call(this); };
      proto.moveTo = function (x, y) { paths.get(this)?.push([x, y]); moveTo.call(this, x, y); };
      proto.lineTo = function (x, y) { paths.get(this)?.push([x, y]); lineTo.call(this, x, y); };
      proto.bezierCurveTo = function (a, b, c, d, x, y) {
        paths.get(this)?.push([a, b], [c, d], [x, y]);
        bezierCurveTo.call(this, a, b, c, d, x, y);
      };
      proto.stroke = function (...args: [] | [Path2D]) {
        const pill = document.querySelector('.current-marker')?.getBoundingClientRect();
        const points = paths.get(this);
        if (pill && points?.length && this.strokeStyle instanceof CanvasGradient) {
          host.__trailFrames.push({ points: [...points], pillX: pill.left, pillY: pill.top + pill.height / 2 });
          if (host.__trailFrames.length > 100) host.__trailFrames.shift();
        }
        Reflect.apply(stroke, this, args);
      };
    });
    await page.goto('/');
    await expect(page.getByTestId('header-price')).toHaveAttribute('data-price', '67001.50');
    await page.clock.runFor(400);
    await expect(page.getByTestId('price')).toHaveAttribute('aria-label', 'Bitcoin 67001.50 US dollars');
    await page.evaluate(() => { (window as unknown as { __trailFrames: unknown[] }).__trailFrames = []; });
    // The final update also adds a digit, changing the animated pill's width.
    for (const [index, price] of [67_101.5, 67_151.5, 100_001.5].entries()) {
      feed.sendBook(price, baseTime + 400 + index * 80);
      await expect(page.getByTestId('header-price')).toHaveAttribute('data-price', price.toFixed(2));
      await page.clock.runFor(80);
    }
    await page.clock.runFor(600);
    const frames = await page.evaluate(() => (window as unknown as {
      __trailFrames: { points: number[][]; pillX: number; pillY: number }[];
    }).__trailFrames);
    expect(frames.length).toBeGreaterThan(2);
    for (const frame of frames) {
      const tip = frame.points.at(-1)!;
      expect(tip[0]).toBeCloseTo(frame.pillX + 1, 0);
      expect(tip[1]).toBeCloseTo(frame.pillY, 0);
      // With rising prices, no past sample or curve control can leap above the live tip.
      // Raw quotes used to draw a spike here before the shared display tween caught up.
      expect(Math.min(...frame.points.map((point) => point[1]))).toBeGreaterThanOrEqual(frame.pillY - 0.01);
    }
  });
}

for (const { name, userAgent, platform, platformId } of [
  { name: 'macOS', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120 Safari/537.36', platform: 'MacIntel', platformId: 'macos' },
  { name: 'Windows', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36', platform: 'Win32', platformId: 'windows' },
  { name: 'Linux', userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36', platform: 'Linux x86_64', platformId: 'linux' },
]) {
  test(`${name} download CTA opens the public website in a new tab`, async ({ page }) => {
    await mockPlatform(page, userAgent, platform);
    await openInstallDialog(page);
    const download = page.getByRole('link', { name: `View downloads for ${name} (opens in a new tab)`, exact: true });
    await expect(download).toBeVisible();
    await expect(download).toHaveAttribute('href', `https://bloxwap.github.io/screensaver/?platform=${platformId}#bitcoin`);
    await expect(download).toHaveAttribute('target', '_blank');
    await expect(page.locator('.install-primary')).toHaveCount(1);
    await expect(page.getByRole('dialog')).not.toContainText('GitHub sign-in');
    await expect(page.getByRole('dialog').locator('a[href*="/actions/"]')).toHaveCount(0);
    await expect(page.locator('.install-options')).toHaveCount(0);
  });
}

test('Android installation acceptance announces status and restores trigger focus', async ({ page }) => {
  await mockPlatform(page, 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36', 'Linux armv8l');
  await mockMarket(page);
  await page.goto('/');
  await expect(page.getByRole('status')).toContainText('Live');
  await page.evaluate(() => {
    const host = window as unknown as { __installPromptCount: number };
    host.__installPromptCount = 0;
    const event = new Event('beforeinstallprompt');
    Object.assign(event, {
      prompt: async () => { host.__installPromptCount += 1; },
      userChoice: Promise.resolve({ outcome: 'accepted' }),
    });
    window.dispatchEvent(event);
  });
  const trigger = page.getByRole('button', { name: /Install/ });
  await clickControl(page, trigger, { attr: 'aria-expanded', value: 'true' });
  await page.getByRole('button', { name: 'Install for Android', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __installPromptCount: number }).__installPromptCount)).toBe(1);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.toast')).toContainText('Installation accepted.');
  await expect(trigger).toBeFocused();
});

test('Android installation dismissal keeps a useful status and dialog focus', async ({ page }) => {
  await mockPlatform(page, 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36', 'Linux armv8l');
  await mockMarket(page);
  await page.goto('/');
  await expect(page.getByRole('status')).toContainText('Live');
  await page.evaluate(() => {
    const event = new Event('beforeinstallprompt');
    Object.assign(event, {
      prompt: async () => {},
      userChoice: Promise.resolve({ outcome: 'dismissed' }),
    });
    window.dispatchEvent(event);
  });
  await clickControl(page, page.getByRole('button', { name: /Install/ }), { attr: 'aria-expanded', value: 'true' });
  await page.getByRole('button', { name: 'Install for Android', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('status')).toContainText('Installation dismissed.');
  await expect(dialog).toContainText('Open the browser menu');
  await expect(page.getByRole('button', { name: 'Install for Android', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Close installation instructions' })).toBeFocused();
});

test('iPadOS uses the native share sheet for home-screen installation', async ({ page }) => {
  await mockPlatform(page, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15', 'MacIntel', 5);
  await page.addInitScript(() => {
    const host = window as unknown as { __shareData: ShareData | null };
    host.__shareData = null;
    Object.defineProperty(navigator, 'share', { configurable: true, value: async (data: ShareData) => { host.__shareData = data; } });
  });
  await openInstallDialog(page);
  await page.getByRole('button', { name: 'Add to Home Screen', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __shareData: ShareData | null }).__shareData?.title)).toBe('Bitcoin · Bloxwap Screensaver');
  expect(await page.evaluate(() => (window as unknown as { __shareData: ShareData | null }).__shareData?.url)).toBe(page.url());
});

test('desktop settings use dialog semantics, restore focus, and close only on a true backdrop click', async ({ page }) => {
  await page.addInitScript(() => {
    const settings = { idleEnabled: false, idleMinutes: 5 };
    Object.defineProperty(window, 'screensaver', { value: {
      dismiss: () => {},
      getSettings: async () => ({ ...settings }),
      setSettings: async (next: typeof settings) => { Object.assign(settings, next); return { ...settings }; },
    } });
  });
  await mockMarket(page);
  await page.goto('/');
  await expect(page.getByRole('status')).toContainText('Live');
  const trigger = page.getByRole('button', { name: /Settings/ });
  await clickControl(page, trigger, { attr: 'aria-expanded', value: 'true' });
  const dialog = page.getByRole('dialog', { name: 'Screensaver settings' });
  const idle = page.getByLabel('Start when my computer is idle');
  await expect(idle).toBeVisible();
  await expect(page.locator('.install-primary')).toHaveCount(0);
  await idle.check();
  await expect(idle).toBeChecked();
  await page.getByLabel('Wait before starting').selectOption('15');
  await expect(page.getByLabel('Wait before starting')).toHaveValue('15');
  const bounds = (await dialog.boundingBox())!;
  await page.mouse.click(bounds.x + 8, bounds.y + bounds.height / 2);
  await expect(dialog).toBeVisible();
  await page.getByRole('button', { name: 'Close settings' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await clickControl(page, trigger, { attr: 'aria-expanded', value: 'true' });
  await page.mouse.click(0, 0);
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test('full-screen grid flows left and reduced motion disables it', async ({ page }, info) => {
  await mockMarket(page);
  await page.goto('/');
  await expect(page.getByTestId('price')).toHaveAttribute('aria-label', 'Bitcoin 67001.50 US dollars');
  const grid = page.locator('.grid-bg');
  const motion = await grid.evaluate((element) => {
    const animation = element.getAnimations()[0];
    if (!animation) throw new Error('Grid animation is missing');
    animation.pause();
    const xAt = (time: number) => {
      animation.currentTime = time;
      return new DOMMatrixReadOnly(getComputedStyle(element).transform).m41;
    };
    const bounds = element.getBoundingClientRect();
    return {
      start: xAt(0), middle: xAt(500), end: xAt(999),
      backgroundSize: getComputedStyle(element).backgroundSize,
      width: bounds.width, height: bounds.height,
      viewportWidth: innerWidth, viewportHeight: innerHeight,
    };
  });
  expect(motion.start).toBeCloseTo(0, 1);
  expect(motion.middle).toBeCloseTo(-25, 1);
  expect(motion.end).toBeCloseTo(-50, 1);
  expect(motion.backgroundSize).toBe('50px 50px');
  expect(motion.width).toBeGreaterThanOrEqual(motion.viewportWidth);
  expect(motion.height).toBe(motion.viewportHeight);
  await expect(page.locator('.masthead')).toHaveCSS('opacity', '1');
  await expect(page.locator('.display-controls')).toHaveCSS('opacity', '0');
  await page.screenshot({ path: info.outputPath('idle.png') });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(grid).toHaveCSS('animation-name', 'none');
  await expect(grid).toHaveCSS('will-change', 'auto');
});

test('reduced transparency keeps materials opaque and removes backdrop filters', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Chromium CDP exposes reduced-transparency emulation');
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] });
  await mockMarket(page);
  await page.goto('/');
  await expect(page.getByTestId('price')).toHaveAttribute('aria-label', 'Bitcoin 67001.50 US dollars');
  expect(await page.evaluate(() => matchMedia('(prefers-reduced-transparency: reduce)').matches)).toBe(true);
  const surfaces = page.locator('.asset-pill, .connection, .preview-return, .qr-link, .display-controls');
  for (const surface of await surfaces.all()) await expect(surface).toHaveCSS('backdrop-filter', 'none');
  expect(await surfaces.evaluateAll((elements) => {
    const reference = document.createElement('div');
    reference.style.background = 'var(--card)';
    document.body.append(reference);
    const background = getComputedStyle(reference).backgroundColor;
    reference.remove();
    return elements.every((element) => getComputedStyle(element).backgroundColor === background);
  })).toBe(true);
  await clickControl(page, page.getByRole('button', { name: /Install/ }), { attr: 'aria-expanded', value: 'true' });
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate((element) => getComputedStyle(element, '::backdrop').backdropFilter)).toBe('none');
});

test('narrow screens keep the header, controls, and QR card in bounds', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await mockMarket(page);
  await page.goto('/');
  await expect(page.getByTestId('header-price')).toHaveAttribute('data-price', '67001.50');
  const asset = await page.locator('.asset-pill').boundingBox();
  const status = await page.locator('.connection').boundingBox();
  expect(asset!.x).toBeGreaterThanOrEqual(0);
  expect(asset!.x + asset!.width).toBeLessThanOrEqual(status!.x);
  expect(status!.x + status!.width).toBeLessThanOrEqual(320);
  await revealControls(page, 160, 300);
  const controls = await page.locator('.display-controls').boundingBox();
  const qr = await page.locator('.qr-link').boundingBox();
  expect(controls!.x).toBeGreaterThanOrEqual(0);
  expect(controls!.x + controls!.width).toBeLessThanOrEqual(320);
  expect(controls!.y + controls!.height).toBeLessThanOrEqual(qr!.y);
  expect(qr!.x).toBeGreaterThanOrEqual(0);
  expect(qr!.x + qr!.width).toBeLessThanOrEqual(320);
  expect(qr!.y + qr!.height).toBeLessThanOrEqual(740);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test.describe('coarse-pointer accessibility', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('browser Controls stays discoverable and all control targets have both minimum dimensions', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockMarket(page);
    await page.goto('/');
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
    const toggle = page.getByRole('button', { name: 'Controls', exact: true });
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.tap();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('.display-controls')).toHaveCSS('opacity', '1');
    for (const button of await page.locator('.display-controls button').all()) {
      const bounds = (await button.boundingBox())!;
      expect(bounds.width).toBeGreaterThanOrEqual(48);
      expect(bounds.height).toBeGreaterThanOrEqual(48);
    }
    await page.getByRole('button', { name: '5M', exact: true }).tap();
    await expect(page.getByRole('button', { name: '5M', exact: true })).toHaveCSS('border-bottom-width', '2px');
    await toggle.tap();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  test('desktop settings retain coarse targets and prevent input zoom', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, 'screensaver', { value: {
        dismiss: () => {},
        getSettings: async () => ({ idleEnabled: false, idleMinutes: 5 }),
        setSettings: async (next: { idleEnabled: boolean; idleMinutes: number }) => next,
      } });
    });
    await mockMarket(page);
    await page.goto('/');
    await expect(page.getByRole('status')).toContainText('Live');
    await expect(page.getByRole('button', { name: 'Controls', exact: true })).toHaveCount(0);
    const settings = page.getByRole('button', { name: /Settings/ });
    await expect(async () => {
      if ((await settings.getAttribute('aria-expanded', { timeout: 2_000 })) === 'true') return;
      await page.touchscreen.tap(40, 100);
      await expect(page.locator('.display-controls')).toHaveCSS('opacity', '1', { timeout: 2_000 });
      if ((await settings.getAttribute('aria-expanded', { timeout: 2_000 })) === 'true') return;
      await settings.tap({ timeout: 4_500 });
      await expect(settings).toHaveAttribute('aria-expanded', 'true', { timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    const select = page.getByLabel('Wait before starting');
    await expect(select).toBeVisible();
    await expect(select).toHaveCSS('font-size', '16px');
    for (const locator of [select, page.locator('.desktop-settings label').first(), page.getByRole('button', { name: 'Close settings' })]) {
      const bounds = (await locator.boundingBox())!;
      expect(bounds.width).toBeGreaterThanOrEqual(48);
      expect(bounds.height).toBeGreaterThanOrEqual(48);
    }
  });
});

test('selected chart window retains a forced-colors indicator', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await mockMarket(page);
  await page.goto('/');
  await expect(page.getByRole('status')).toContainText('Live');
  const selected = page.getByRole('button', { name: '1H', exact: true });
  await clickControl(page, selected, { attr: 'aria-pressed', value: 'true' });
  await expect(selected).toHaveAttribute('aria-pressed', 'true');
  await expect(selected).toHaveCSS('border-bottom-width', '2px');
  await expect(selected).toHaveCSS('outline-style', 'solid');
});

test('server-delayed prices are never labeled live', async ({ page }) => {
  await mockMarket(page, { stale: true });
  await page.goto('/');
  await expect(page.getByTestId('price')).toHaveAttribute('aria-label', 'Bitcoin 67001.50 US dollars');
  await expect(page.getByRole('status')).toContainText('Price delayed');
  await expect(page.locator('.stale-label')).toContainText('Last update');
});

test('history failure does not prevent fresh streaming prices', async ({ page }) => {
  await mockMarket(page, { historyFails: true });
  await page.goto('/');
  await expect(page.getByRole('status')).toContainText('Live');
  await expect(page.getByTestId('price')).toHaveAttribute('aria-label', 'Bitcoin 67001.50 US dollars');
  await expect(page.locator('.history-note')).toBeVisible({ timeout: 20_000 });
});

test('disconnect preserves the last price; reconnect restores streaming', async ({ page }) => {
  const baseTime = 1_800_000_000_000;
  let now = baseTime;
  await page.clock.install({ time: baseTime - 60_000 });
  await page.clock.pauseAt(baseTime);
  const feed = await mockMarket(page, { now: () => now });
  await page.goto('/');
  await expect(page.getByRole('status')).toContainText('Live');
  // Advance past React's 300ms Suspense fallback throttle so lazy LiveChart always commits.
  now += 350;
  await page.clock.runFor(350);
  await expect(page.getByTestId('price')).toHaveAttribute('aria-label', 'Bitcoin 67001.50 US dollars');
  await page.context().setOffline(true);
  feed.close();
  await expect(page.getByRole('status')).toContainText('Offline');
  await expect(page.getByTestId('price')).toHaveAttribute('aria-label', 'Bitcoin 67001.50 US dollars');
  const opensBeforeReconnect = feed.socketOpens;
  await page.context().setOffline(false);
  for (let elapsed = 0; elapsed < 6_000 && feed.socketOpens === opensBeforeReconnect; elapsed += 250) {
    now += 250;
    await page.clock.runFor(250);
  }
  await expect(page.locator('.screensaver.is-live')).toBeVisible();
  feed.sendBook(67012.5);
  await expect(page.getByTestId('price')).toHaveAttribute('aria-label', 'Bitcoin 67012.50 US dollars');
});

for (const asset of [
  { symbol: 'BTC', name: 'Bitcoin', slug: 'bitcoin', price: 67001.5 },
  { symbol: 'SOL', name: 'Solana', slug: 'solana', price: 154.25 },
  { symbol: 'ETH', name: 'Ethereum', slug: 'ethereum', price: 3412.75 },
  { symbol: 'HYPE', name: 'Hyperliquid', slug: 'hyperliquid', price: 38.45 },
]) {
  test(`${asset.symbol} preview subscribes to its market and retains its identity on reload`, async ({ page }) => {
    const feed = await mockMarket(page, { symbol: asset.symbol, price: asset.price });
    await page.goto(`/?asset=${asset.symbol}`);
    await expect(page.getByTestId('price')).toHaveAttribute('aria-label', `${asset.name} ${asset.price.toFixed(2)} US dollars`);
    await expect(page.locator('.screensaver')).toHaveAttribute('data-asset', asset.symbol);
    await expect(page).toHaveTitle(`Bloxwap Screensaver · ${asset.name}`);
    await expect(page.locator('.asset-symbol')).toHaveText(asset.name);
    await expect(page.locator('.asset-pill img')).toHaveAttribute('src', new RegExp(`brand/${asset.symbol}\\.svg$`));
    await expect(page.getByRole('link', { name: `Open ${asset.name} on Bloxwap`, exact: true })).toHaveAttribute('href', `https://bloxwap.app/trade/${asset.symbol}`);
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', new RegExp(`manifest-${asset.symbol.toLowerCase()}\\.webmanifest$`));
    await expect.poll(() => feed.activeSubscriptions.map((entry) => `${entry.type}:${entry.coin}`)).toEqual([`l2Book:${asset.symbol}`]);
    expect(feed.allSubscriptions.every((entry) => entry.coin === asset.symbol && entry.type === 'l2Book')).toBe(true);
    expect(feed.socketSubscriptions.every((entries) => entries.filter((entry) => entry.type === 'l2Book').length <= 1)).toBe(true);
    await expect.poll(() => feed.historySymbols.length).toBeGreaterThan(0);
    expect(new Set(feed.historySymbols)).toEqual(new Set([asset.symbol]));

    // A frame for another market must not change this edition's price or identity.
    feed.sendBook(99999.5, undefined, asset.symbol === 'BTC' ? 'ETH' : 'BTC');
    feed.sendBook(asset.price + 1);
    await expect(page.getByTestId('header-price')).toHaveAttribute('data-price', (asset.price + 1).toFixed(2));
    await expect(page.locator('.asset-symbol')).toHaveText(asset.name);

    await page.reload();
    await expect(page.getByTestId('price')).toHaveAttribute('aria-label', `${asset.name} ${asset.price.toFixed(2)} US dollars`);
    await expect(page).toHaveURL(new RegExp(`asset=${asset.symbol}$`));
    await expect(page.getByRole('link', { name: 'Back to screensaver downloads' })).toBeVisible();
  });
}

test('unknown asset input safely selects Bitcoin', async ({ page }) => {
  const feed = await mockMarket(page);
  await page.goto('/?asset=../../unlisted');
  await expect(page.locator('.screensaver')).toHaveAttribute('data-asset', 'BTC');
  await expect(page.getByTestId('price')).toHaveAttribute('aria-label', 'Bitcoin 67001.50 US dollars');
  expect(feed.allSubscriptions.every((entry) => entry.coin === 'BTC')).toBe(true);
  await expect(page.getByRole('link', { name: 'Open Bitcoin on Bloxwap', exact: true })).toHaveAttribute('href', 'https://bloxwap.app/trade/BTC');
});

test('changing asset through browser navigation resets the previous display', async ({ page }) => {
  await mockMarket(page, { symbol: 'HYPE', price: 38.45 });
  await page.goto('/?asset=HYPE');
  await expect(page.getByTestId('header-price')).toHaveAttribute('data-price', '38.45');
  const next = await mockMarket(page, { symbol: 'SOL', price: 154.25 });
  await page.evaluate(() => {
    history.pushState(null, '', '?asset=SOL');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(page.getByTestId('price')).toHaveAttribute('aria-label', 'Solana 154.25 US dollars');
  await expect(page.locator('.asset-symbol')).toHaveText('Solana');
  await expect(page.locator('.qr-copy')).toContainText('Trade SOL');
  expect(next.allSubscriptions.every((entry) => entry.coin === 'SOL')).toBe(true);
});

test('browser previews ignore desktop idle mode and retain visible navigation', async ({ page }) => {
  await mockMarket(page, { symbol: 'HYPE', price: 38.45 });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?asset=HYPE&mode=idle');
  await expect(page.locator('.screensaver')).not.toHaveClass(/automatic/);
  await expect(page.getByRole('link', { name: 'Back to screensaver downloads' })).toHaveAttribute('href', 'https://bloxwap.github.io/screensaver/#hyperliquid');
  await revealControls(page, 120, 200);
  await expect(page.getByRole('navigation', { name: 'Screensaver controls' })).toHaveCSS('opacity', '1');
  const asset = await page.locator('.asset-pill').boundingBox();
  const status = await page.locator('.connection').boundingBox();
  expect(asset!.x + asset!.width).toBeLessThanOrEqual(status!.x);
  expect(status!.x + status!.width).toBeLessThanOrEqual(390);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('page restoration restarts exactly one selected-asset subscription', async ({ page }) => {
  const feed = await mockMarket(page, { symbol: 'SOL', price: 154.25 });
  await page.goto('/?asset=SOL');
  await expect(page.getByRole('status')).toContainText('Live');
  await expect.poll(() => feed.activeSubscriptions.map((entry) => `${entry.type}:${entry.coin}`)).toEqual(['l2Book:SOL']);
  const closesBeforeHide = feed.socketCloses;
  await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
  await expect.poll(() => feed.socketCloses).toBeGreaterThan(closesBeforeHide);
  const opensBeforeShow = feed.socketOpens;
  await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  await expect.poll(() => feed.socketOpens).toBeGreaterThan(opensBeforeShow);
  await expect.poll(() => feed.activeSubscriptions.map((entry) => `${entry.type}:${entry.coin}`)).toEqual(['l2Book:SOL']);
  expect(feed.allSubscriptions.every((entry) => entry.coin === 'SOL' && entry.type === 'l2Book')).toBe(true);
  expect(feed.socketSubscriptions.every((entries) => entries.filter((entry) => entry.type === 'l2Book').length <= 1)).toBe(true);
  await expect(page.getByTestId('price')).toHaveAttribute('aria-label', 'Solana 154.25 US dollars');
});

test('Solana installation links back to the Solana download row', async ({ page }) => {
  await mockPlatform(page, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 'MacIntel');
  await mockMarket(page, { symbol: 'SOL', price: 154.25 });
  await page.goto('/?asset=SOL');
  await expect(page.getByRole('status')).toContainText('Live');
  await clickControl(page, page.getByRole('button', { name: /Install/ }), { attr: 'aria-expanded', value: 'true' });
  await expect(page.getByRole('heading', { name: 'Keep Solana in view.' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'View downloads for macOS (opens in a new tab)', exact: true })).toHaveAttribute('href', 'https://bloxwap.github.io/screensaver/?platform=macos#solana');
});

test('wake lock remains opt-in and recovers when visibility changes during a pending release', async ({ page }) => {
  type WakeState = {
    requests: number; firstReleases: number; secondReleases: number; hidden: boolean;
    resolveRequest: () => void; finishRelease: () => void;
  };
  await page.addInitScript(() => {
    const state = { requests: 0, firstReleases: 0, secondReleases: 0, hidden: false,
      resolveRequest: () => {}, finishRelease: () => {} };
    (window as unknown as { __wake: typeof state }).__wake = state;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => state.hidden });
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: {
      request: () => {
        state.requests += 1;
        if (state.requests === 1) return new Promise((resolve) => {
          state.resolveRequest = () => resolve({ released: false, release: () => {
            state.firstReleases += 1;
            return new Promise<void>((done) => { state.finishRelease = done; });
          } });
        });
        return Promise.resolve({ released: false, release: async () => { state.secondReleases += 1; } });
      },
    } });
  });
  await mockMarket(page);
  await page.goto('/');
  await expect(page.getByRole('status')).toContainText('Live');
  expect(await page.evaluate(() => (window as unknown as { __wake: WakeState }).__wake.requests)).toBe(0);
  const awake = page.getByRole('button', { name: 'Keep screen awake' });
  await clickControl(page, awake, { attr: 'aria-pressed', value: 'true' }, 120, 200);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __wake: WakeState }).__wake.requests)).toBe(1);
  await page.evaluate(() => {
    const state = (window as unknown as { __wake: WakeState }).__wake;
    state.hidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
    state.resolveRequest();
  });
  await expect.poll(() => page.evaluate(() => (window as unknown as { __wake: WakeState }).__wake.firstReleases)).toBe(1);
  await page.evaluate(() => {
    const state = (window as unknown as { __wake: WakeState }).__wake;
    state.hidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
    state.finishRelease();
  });
  await expect.poll(() => page.evaluate(() => (window as unknown as { __wake: WakeState }).__wake.requests)).toBe(2);
  await expect(awake).toHaveAttribute('aria-pressed', 'true');
  await clickControl(page, awake, { attr: 'aria-pressed', value: 'false' }, 120, 200);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __wake: WakeState }).__wake.secondReleases)).toBe(1);
  await expect(awake).toHaveAttribute('aria-pressed', 'false');
});

for (const asset of [
  { symbol: 'BTC', name: 'Bitcoin', price: 67001.5, isPreview: false },
  { symbol: 'SOL', name: 'Solana', price: 154.25, isPreview: true },
  { symbol: 'ETH', name: 'Ethereum', price: 3412.75, isPreview: false },
  { symbol: 'HYPE', name: 'Hyperliquid', price: 38.45, isPreview: true },
]) {
  test(`${asset.symbol} native host fixes its edition and owns the display controls`, async ({ page }) => {
    await page.addInitScript(({ symbol, isPreview }) => {
      Object.defineProperty(window, 'nativeScreensaver', { value: Object.freeze({ asset: symbol, isPreview }) });
      const calls = { wake: 0, fullscreen: 0 };
      (window as unknown as { __nativeCalls: typeof calls }).__nativeCalls = calls;
      Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: {
        request: async () => { calls.wake += 1; return { released: false, release: async () => {} }; },
      } });
      Object.defineProperty(Element.prototype, 'requestFullscreen', { configurable: true, value: async () => { calls.fullscreen += 1; } });
    }, asset);
    const feed = await mockMarket(page, { symbol: asset.symbol, price: asset.price });
    const conflictingAsset = asset.symbol === 'BTC' ? 'SOL' : 'BTC';
    await page.goto(`/?asset=${conflictingAsset}&mode=idle`);
    await expect(page.locator('.screensaver')).toHaveAttribute('data-host', 'native');
    await expect(page.locator('.screensaver')).toHaveAttribute('data-asset', asset.symbol);
    await expect(page.getByTestId('price')).toHaveAttribute('aria-label', `${asset.name} ${asset.price.toFixed(2)} US dollars`);
    await expect(page).toHaveTitle(`Bloxwap Screensaver · ${asset.name}`);
    await expect(page.locator('.asset-symbol')).toHaveText(asset.name);
    await expect(page.locator('.asset-pill img')).toHaveAttribute('src', `./brand/${asset.symbol}.svg`);
    // Native Settings thumbnails hide the QR at compact sizes; its destination
    // remains edition-specific whenever the QR is shown in a larger preview.
    await expect(page.getByRole('link', { name: `Open ${asset.name} on Bloxwap`, exact: true, includeHidden: true })).toHaveAttribute('href', `https://bloxwap.app/trade/${asset.symbol}`);
    await expect.poll(() => feed.activeSubscriptions.map((entry) => `${entry.type}:${entry.coin}`)).toEqual([`l2Book:${asset.symbol}`]);
    expect(feed.allSubscriptions.every((entry) => entry.coin === asset.symbol && entry.type === 'l2Book')).toBe(true);
    expect(feed.socketSubscriptions.every((entries) => entries.filter((entry) => entry.type === 'l2Book').length <= 1)).toBe(true);

    // A native bundle's identity must not change through a browser navigation API.
    await page.evaluate((nextAsset) => {
      history.pushState(null, '', `?asset=${nextAsset}`);
      dispatchEvent(new PopStateEvent('popstate'));
    }, conflictingAsset);
    await page.mouse.move(120, 200);
    await page.keyboard.press('Tab');
    await expect(page.locator('.screensaver')).toHaveAttribute('data-asset', asset.symbol);
    await expect(page.locator('.screensaver')).toHaveClass(/automatic/);
    await expect(page.locator('.screensaver')).not.toHaveClass(/controls-visible/);
    await expect(page.getByRole('navigation', { name: 'Screensaver controls' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Install|Settings/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Controls', exact: true })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Back to screensaver downloads' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Keep screen awake' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Enter full screen|Exit full screen/ })).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('link[rel="manifest"]')).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __nativeCalls: { wake: number; fullscreen: number } }).__nativeCalls)).toEqual({ wake: 0, fullscreen: 0 });
    expect(feed.activeSubscriptions.map((entry) => `${entry.type}:${entry.coin}`)).toEqual([`l2Book:${asset.symbol}`]);
    expect(feed.allSubscriptions.every((entry) => entry.coin === asset.symbol && entry.type === 'l2Book')).toBe(true);
    expect(feed.socketSubscriptions.every((entries) => entries.filter((entry) => entry.type === 'l2Book').length <= 1)).toBe(true);
  });
}

test('native-looking URL parameters cannot activate the native host', async ({ page }) => {
  await mockMarket(page, { symbol: 'SOL', price: 154.25 });
  await page.goto('/?asset=SOL&mode=native&nativeScreensaver=true&isPreview=true');
  await expect(page.getByTestId('price')).toHaveAttribute('aria-label', 'Solana 154.25 US dollars');
  await expect(page.locator('.screensaver')).toHaveAttribute('data-host', 'browser');
  await expect(page.locator('.screensaver')).not.toHaveClass(/automatic/);
  await expect(page.getByRole('link', { name: 'Back to screensaver downloads' })).toBeVisible();
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', /manifest-sol\.webmanifest$/);
  await revealControls(page, 120, 200);
  await expect(page.getByRole('navigation', { name: 'Screensaver controls' })).toHaveCSS('opacity', '1');
  await expect(page.getByRole('button', { name: /Install/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Enter full screen' })).toBeVisible();
});

for (const asset of [
  { symbol: 'BTC', name: 'Bitcoin', price: 67001.5 },
  { symbol: 'SOL', name: 'Solana', price: 154.25 },
  { symbol: 'ETH', name: 'Ethereum', price: 3412.75 },
  { symbol: 'HYPE', name: 'Hyperliquid', price: 38.45 },
]) {
  test(`${asset.symbol} native Settings thumbnail keeps the quote and chart clear at compact sizes`, async ({ page }, info) => {
    await page.addInitScript((symbol) => {
      Object.defineProperty(window, 'nativeScreensaver', { value: Object.freeze({ asset: symbol, isPreview: true }) });
    }, asset.symbol);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await mockMarket(page, { symbol: asset.symbol, price: asset.price });
    await page.setViewportSize({ width: 320, height: 240 });
    await page.goto('/');
    await expect(page.locator('.screensaver')).toHaveAttribute('data-native-preview', 'true');
    await expect(page.getByTestId('price')).toHaveAttribute('aria-label', `${asset.name} ${asset.price.toFixed(2)} US dollars`);
    await expect(page.getByRole('status')).toContainText('Live');

    for (const height of [240, 180]) {
      await page.setViewportSize({ width: 320, height });
      await expect(page.locator('.asset-symbol')).toBeVisible();
      await expect(page.locator('.connection')).toBeVisible();
      await expect(page.getByTestId('price')).toBeVisible();
      await expect(page.locator('.chart-plot canvas').first()).toBeVisible();
      await expect(page.locator('.qr-block')).not.toBeVisible();
      const layout = await page.evaluate(() => {
        const bounds = (selector: string) => {
          const rect = document.querySelector(selector)!.getBoundingClientRect();
          return { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height };
        };
        return { asset: bounds('.asset-pill'), status: bounds('.connection'), price: bounds('.current-marker'),
          chart: bounds('.chart-plot canvas'), screen: bounds('.screensaver') };
      });
      for (const [name, bounds] of Object.entries(layout)) {
        expect(bounds.width, `${name} has width at 320×${height}`).toBeGreaterThan(0);
        expect(bounds.height, `${name} has height at 320×${height}`).toBeGreaterThan(0);
        expect(bounds.x, `${name} left edge at 320×${height}`).toBeGreaterThanOrEqual(-0.5);
        expect(bounds.y, `${name} top edge at 320×${height}`).toBeGreaterThanOrEqual(-0.5);
        expect(bounds.right, `${name} right edge at 320×${height}`).toBeLessThanOrEqual(320.5);
        expect(bounds.bottom, `${name} bottom edge at 320×${height}`).toBeLessThanOrEqual(height + 0.5);
      }
      const separate = (a: typeof layout.asset, b: typeof layout.asset) =>
        a.right <= b.x || b.right <= a.x || a.bottom <= b.y || b.bottom <= a.y;
      expect(separate(layout.asset, layout.status), 'asset and status must not overlap').toBe(true);
      expect(separate(layout.asset, layout.price), 'asset header and main quote must not overlap').toBe(true);
      expect(separate(layout.status, layout.price), 'connection status and main quote must not overlap').toBe(true);
      await page.screenshot({ path: info.outputPath(`${asset.symbol.toLowerCase()}-native-settings-${height}.png`) });
    }
  });
}

test('compact browser previews keep the masthead, controls, and QR usable', async ({ page }) => {
  await mockMarket(page);
  await page.setViewportSize({ width: 320, height: 240 });
  await page.goto('/?isPreview=true&nativeScreensaver=true');
  await expect(page.getByTestId('price')).toHaveAttribute('aria-label', 'Bitcoin 67001.50 US dollars');
  await expect(page.locator('.screensaver')).toHaveAttribute('data-host', 'browser');
  expect(await page.locator('.screensaver').getAttribute('data-native-preview')).toBeNull();
  const qrLink = page.getByRole('link', { name: 'Open Bitcoin on Bloxwap', exact: true });
  await expect(page.locator('.qr-block')).toBeVisible();
  await expect(qrLink).toBeVisible();
  await revealControls(page, 160, 120);
  const layout = await page.evaluate(() => {
    const bounds = (selector: string) => {
      const rect = document.querySelector(selector)!.getBoundingClientRect();
      return { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom };
    };
    return { asset: bounds('.asset-pill'), status: bounds('.connection'), controls: bounds('.display-controls'), qr: bounds('.qr-link') };
  });
  const separate = (a: typeof layout.asset, b: typeof layout.asset) =>
    a.right <= b.x || b.right <= a.x || a.bottom <= b.y || b.bottom <= a.y;
  expect(separate(layout.asset, layout.status)).toBe(true);
  expect(separate(layout.controls, layout.qr)).toBe(true);
  for (const bounds of Object.values(layout)) {
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.y).toBeGreaterThanOrEqual(0);
    expect(bounds.right).toBeLessThanOrEqual(320);
    expect(bounds.bottom).toBeLessThanOrEqual(240);
  }
});

test('full native display keeps its QR outside the Settings thumbnail mode', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'nativeScreensaver', { value: Object.freeze({ asset: 'BTC', isPreview: false }) });
  });
  await mockMarket(page);
  await page.setViewportSize({ width: 640, height: 360 });
  await page.goto('/');
  await expect(page.getByTestId('price')).toHaveAttribute('aria-label', 'Bitcoin 67001.50 US dollars');
  await expect(page.locator('.screensaver')).toHaveAttribute('data-native-preview', 'false');
  await expect(page.locator('.qr-block')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open Bitcoin on Bloxwap', exact: true })).toBeVisible();
});
