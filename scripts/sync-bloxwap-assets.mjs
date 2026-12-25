import { readFile, writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';

// Losslessly strip verbose Figma export markup while preserving chromatic Display P3 colors and exact path geometry.
function optimizeBrandSvg(svg) {
  return svg
    .replace(/<(stop|path|rect)([^>]*?)><\/\1>/g, '<$1$2/>')
    .replace(/(?:stop-color|fill):color\(display-p3 (\d+(?:\.\d+)?) \1 \1\);?/g, '')
    .replace(/(?:stop|fill)-opacity:1;?/g, '')
    .replace(/ (fill|stop-color)="([^"]+)" style="\1:\2;?"/g, ' $1="$2"')
    .replace(/ stroke="black" stroke-opacity="0\.1" style="stroke:black;stroke-opacity:0\.1;"/g, ' stroke="black" stroke-opacity="0.1"')
    .replace(/ style="stop-color:black;?"/g, ' stop-color="black"')
    .replace(/ style=""/g, '')
    .replace(/;"/g, '"')
    .replace(/>\s+</g, '><')
    .trim() + '\n';
}

async function compressTtfToWoff2(buffer) {
  const scratch = await mkdtemp(join(tmpdir(), 'bloxwap-woff2-'));
  try {
    const ttfPath = join(scratch, 'font.ttf');
    await writeFile(ttfPath, buffer);
    execFileSync('woff2_compress', [ttfPath], { stdio: 'inherit' });
    return await readFile(join(scratch, 'font.woff2'));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

// Keep public builds independent of the sibling monorepo. Refresh only this explicit
// set of shared design assets; no application configuration or credentials are copied.
const source = resolve(process.argv[2] ?? '../monorepo');
const files = [
  ['packages/markets/svg/BTC.svg', 'public/brand/BTC.svg', optimizeBrandSvg],
  ['packages/markets/svg/SOL.svg', 'public/brand/SOL.svg', optimizeBrandSvg],
  ['packages/markets/svg/ETH.svg', 'public/brand/ETH.svg', optimizeBrandSvg],
  ['packages/markets/svg/HYPE.svg', 'public/brand/HYPE.svg', optimizeBrandSvg],
  ['packages/tokens/src/brand.ts', 'src/bloxwap/brand.ts'],
  ['packages/trading-core/src/chart-math.ts', 'src/bloxwap/chart-math.ts'],
  ['packages/ui/src/components/brand-wordmark.tsx', 'src/bloxwap/BrandWordmark.tsx', (text) => text.replace('@workspace/tokens/brand', './brand')],
  ['packages/ui/src/styles/tokens.generated.css', 'src/bloxwap/tokens.css', (text) => text.replace(/@theme(?: inline)?\s*\{[^}]*\}/g, '').trimEnd() + '\n'],
  ['node_modules/@bloxwap/font/fonts/BloxwapSans/BloxwapSans-Variable.latin.woff2', 'public/brand/BloxwapSans-Variable.latin.woff2'],
  ['node_modules/@bloxwap/font/fonts/BloxwapSans/BloxwapSans-Variable.other.woff2', 'public/brand/BloxwapSans-Variable.other.woff2'],
  ['node_modules/@bloxwap/font/fonts/BloxwapMono/BloxwapMono-Variable.latin.woff2', 'public/brand/BloxwapMono-Variable.latin.woff2'],
  ['packages/tokens/assets/fonts/Bloxwap-OFL.txt', 'config/licenses/Bloxwap-OFL.txt'],
  ['apps/app/public/fonts/SpaceGrotesk-Bold.ttf', 'public/brand/SpaceGrotesk-Bold.woff2', null, compressTtfToWoff2],
  ['apps/app/public/fonts/OFL.txt', 'config/licenses/SpaceGrotesk-OFL.txt', (text) => text.replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '')],
];
const manifest = {
  repository: 'bloxwap/monorepo',
  commit: execFileSync('git', ['-C', source, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  fontVersion: JSON.parse(await readFile(resolve(source, 'node_modules/@bloxwap/font/package.json'), 'utf8')).version,
  files: [],
};
for (const [from, to, transform, binaryTransform] of files) {
  const original = await readFile(resolve(source, from));
  const output = binaryTransform
    ? await binaryTransform(original)
    : transform ? Buffer.from(transform(original.toString('utf8'))) : original;
  await mkdir(dirname(to), { recursive: true });
  await writeFile(to, output);
  manifest.files.push({ source: from, destination: to, sourceSha256: createHash('sha256').update(original).digest('hex'), sha256: createHash('sha256').update(output).digest('hex') });
}
await writeFile('src/bloxwap/provenance.json', `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Synced ${files.length} Bloxwap assets from ${manifest.commit.slice(0, 7)}.`);
