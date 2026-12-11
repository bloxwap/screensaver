import { readFile, writeFile } from 'node:fs/promises';

const packages = ['@bloxwap/chart', '@bloxwap/hyperliquid', '@number-flow/react', 'number-flow', 'esm-env', 'qrcode.react', 'react', 'react-dom', 'scheduler', 'valibot', 'workbox-core', 'workbox-window', 'workbox-precaching', 'workbox-routing', 'workbox-strategies'];
const fonts = ['Bloxwap', 'SpaceGrotesk'];

const [packageSections, fontSections, current] = await Promise.all([
  Promise.all(packages.map(async (name) => {
    let license;
    for (const file of ['LICENSE', 'LICENSE.md', 'LICENSE.txt']) {
      try { license = await readFile(`node_modules/${name}/${file}`, 'utf8'); break; } catch { /* Try the package's next conventional license filename. */ }
    }
    if (!license) throw new Error(`Missing license for bundled dependency ${name}`);
    return `${name}\n${'-'.repeat(name.length)}\n${license}`;
  })),
  Promise.all(fonts.map(async (font) => `${font}\n${await readFile(`public/brand/${font}-OFL.txt`, 'utf8')}`)),
  readFile('public/third-party-notices.txt', 'utf8').catch(() => null),
]);

const next = ['Third-party software and font notices\nBloxwap Screensaver\n', ...packageSections, ...fontSections]
  .join('\n\n')
  .replace(/\r\n/g, '\n')
  .replace(/[ \t]+$/gm, '');

if (current !== next) {
  await writeFile('public/third-party-notices.txt', next);
}
