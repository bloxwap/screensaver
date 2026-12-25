import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { extname, join, relative, sep } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA, type ManifestOptions } from 'vite-plugin-pwa';
import assets from './config/assets.json' with { type: 'json' };

const PRECACHE_EXTENSIONS = new Set(['.js', '.css', '.html', '.svg', '.png', '.woff2', '.wasm', '.webmanifest']);
// vite-plugin-pwa appends includeAssets, manifest icons, and manifest.webmanifest after manifestTransforms;
// exclude them from walkDist so every precached asset appears exactly once.
const PRECACHE_EXCLUDED = new Set([
  'sw.js',
  'trayTemplate.png',
  'icon.svg',
  'apple-touch-icon.png',
  'icon-192.png',
  'icon-512.png',
  'manifest.webmanifest',
]);

async function walkDist(directory: string, root = directory): Promise<{ url: string; revision: string | null; size: number }[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const results: { url: string; revision: string | null; size: number }[] = [];
  for (const entry of entries) {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      results.push(...await walkDist(fullPath, root));
      continue;
    }
    if (!entry.isFile()) continue;
    const url = relative(root, fullPath).split(sep).join('/');
    if (PRECACHE_EXCLUDED.has(url) || /^workbox-.*\.js$/.test(url)) continue;
    if (!PRECACHE_EXTENSIONS.has(extname(entry.name))) continue;
    const data = await readFile(fullPath);
    const revision = /^assets\/.*-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/.test(url)
      ? null
      : createHash('md5').update(data).digest('hex');
    results.push({ url, revision, size: data.length });
  }
  return results;
}

const manifest: Partial<ManifestOptions> = {
  name: 'Bloxwap Screensaver',
  short_name: 'Screensaver',
  description: 'Bitcoin, Solana, Ethereum, and Hyperliquid. Live market prices by Bloxwap.',
  // Omitting id lets the fully resolved start_url identify the app. A relative
  // manifest id resolves against the origin, not the preview's directory.
  start_url: './',
  scope: './',
  display: 'standalone',
  display_override: ['fullscreen', 'standalone'],
  background_color: '#0a0a0a',
  theme_color: '#0a0a0a',
  icons: [
    { src: 'icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
  ],
};

function editionManifests(): Plugin {
  const editions = new Map(assets.map((asset) => [
    `manifest-${asset.symbol.toLowerCase()}.webmanifest`,
    JSON.stringify({ ...manifest, name: `${asset.name} · Bloxwap Screensaver`, short_name: asset.name,
      description: `${asset.name}, in motion. Live market prices by Bloxwap.`, start_url: `./?asset=${asset.symbol}` }),
  ]));
  return {
    name: 'screensaver-edition-manifests',
    generateBundle() {
      for (const [fileName, source] of editions) this.emitFile({ type: 'asset', fileName, source });
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const source = editions.get((request.url ?? '').split('?')[0].replace(/^\//, ''));
        if (!source) return next();
        response.setHeader('Content-Type', 'application/manifest+json');
        response.end(source);
      });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [
    {
      name: 'development-csp',
      apply: 'serve',
      // Vite's development refresh preamble needs inline script execution.
      // The packaged app retains the strict policy from index.html.
      transformIndexHtml: (html) => html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, ''),
    },
    react(),
    editionManifests(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: null,
      scope: './',
      includeAssets: ['icon.svg', 'apple-touch-icon.png'],
      manifest,
      workbox: {
        // Walk dist directly via manifestTransforms to avoid workbox-build's bundled glob@11/minimatch@11 mismatch.
        globPatterns: [],
        manifestTransforms: [
          async (entries) => {
            const seen = new Set(entries.map((entry) => entry.url));
            const discovered = await walkDist('dist');
            const manifest = [...entries];
            for (const item of discovered) {
              if (!seen.has(item.url)) {
                seen.add(item.url);
                manifest.push(item);
              }
            }
            manifest.sort((a, b) => a.url.localeCompare(b.url));
            return { manifest, warnings: [] };
          },
        ],
        // Only the application shell is cached. Prices always come from Hyperliquid.
        navigateFallback: 'index.html',
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  server: { port: 5173, strictPort: true },
  preview: { port: 5173, strictPort: true },
});
