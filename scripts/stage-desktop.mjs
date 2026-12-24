import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { runMain } from './lib/cli.mjs';
import { desktopOptions, parseDesktopArgs } from './lib/desktop-config.cjs';

const DESKTOP_EXCLUDED_FILES = new Set([
  'sw.js',
  'icon-192.png',
  'icon-512.png',
  'apple-touch-icon.png',
  'icon.svg',
]);

function includeDesktopRendererFile(root, file, symbol) {
  const rel = path.relative(root, file).split(path.sep).join('/');
  if (!rel) return true;
  if (DESKTOP_EXCLUDED_FILES.has(rel)) return false;
  if (/^workbox-.*\.js$/.test(rel)) return false;
  if (/^manifest(?:-[a-z0-9]+)?\.webmanifest$/.test(rel)) return false;
  if (/^assets\/(?:workbox-window\.|virtual_pwa-register-)/.test(rel)) return false;
  if (/^brand\/.*-OFL\.txt$/.test(rel)) return false;
  const coinSvg = /^brand\/([A-Z0-9]+)\.svg$/.exec(rel);
  if (coinSvg && coinSvg[1] !== symbol) return false;
  return true;
}

/** Each edition/OS/architecture owns its staging directory, so matrix jobs cannot mix assets. */
export async function stageDesktop(input = {}) {
  const options = desktopOptions(input);
  if (options.platform === 'macos') throw new Error('Mac distribution uses a native .saver bundle; use desktop-build.mjs instead of Electron staging.');
  const source = path.join(options.projectRoot, 'dist');
  if (!(await stat(path.join(source, 'index.html')).catch(() => null))?.isFile()) {
    throw new Error('Missing dist/index.html. Run npm run build before staging the desktop app.');
  }
  const destination = options.stageDirectory;
  await rm(destination, { recursive: true, force: true });
  await mkdir(destination, { recursive: true });
  await cp(source, path.join(destination, 'dist'), {
    recursive: true,
    filter: (file) => includeDesktopRendererFile(source, file, options.asset.symbol),
  });
  await cp(path.join(options.projectRoot, 'desktop'), path.join(destination, 'desktop'), {
    recursive: true,
    filter: (file) => !file.endsWith('.test.cjs') && !file.endsWith('edition.json'),
  });
  const edition = { symbol: options.asset.symbol, name: options.asset.name, slug: options.asset.slug };
  await writeFile(path.join(destination, 'desktop/edition.json'), `${JSON.stringify(edition, null, 2)}\n`);
  // Vite bundles renderer dependencies. A tiny package manifest prevents Electron
  // Builder from shipping workspace, font, SDK, test, or documentation packages.
  const manifest = {
    name: options.identity,
    version: options.version,
    description: `A live ${options.asset.name} screensaver, powered by Bloxwap and Hyperliquid.`,
    productName: options.productName,
    screensaverAsset: options.asset.symbol,
    author: { name: 'Bloxwap', email: 'support@bloxwap.com' },
    homepage: 'https://bloxwap.github.io/screensaver/',
    repository: options.metadata.repository,
    main: 'desktop/main.cjs',
    private: true,
  };
  await writeFile(path.join(destination, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  // Reject incomplete renderer output before handing this edition to the packager.
  await readFile(path.join(destination, manifest.main));
  await readFile(path.join(destination, 'dist/third-party-notices.txt'));
  return options;
}

export async function main(args = process.argv.slice(2), overrides = {}) {
  const options = await stageDesktop({ ...parseDesktopArgs(args), ...overrides });
  console.log(`Staged ${options.productName} for ${options.platform}/${options.arch}: ${options.stageDirectory}`);
  return options;
}

void runMain(import.meta.url, main);
