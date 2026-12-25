import { defineConfig, devices } from '@playwright/test';

const parsedPort = Number(process.env.SITE_TEST_PORT);
const port = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 3907;
const parsedWorkers = Number(process.env.PLAYWRIGHT_WORKERS);
const workers = Number.isInteger(parsedWorkers) && parsedWorkers > 0 ? parsedWorkers : 2;
const deployed = process.env.DOCS_URL;
const baseURL = (deployed ?? `http://127.0.0.1:${port}/screensaver/`).replace(/\/?$/, '/');

export default defineConfig({
  testDir: './tests/site',
  fullyParallel: true,
  workers,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  outputDir: 'test-results/site',
  use: { baseURL, screenshot: 'only-on-failure', trace: 'retain-on-failure', serviceWorkers: 'block' },
  projects: [
    { name: 'site-chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    { name: 'site-webkit-mobile', use: { ...devices['iPhone 13'], defaultBrowserType: 'webkit' } },
  ],
  webServer: deployed ? undefined : {
    command: 'node scripts/serve-site.mjs',
    env: { PORT: String(port) },
    url: baseURL,
    reuseExistingServer: false,
  },
});
