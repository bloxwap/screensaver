import sharp from 'sharp';
import { writeFile } from 'node:fs/promises';
import { brandIconSvg, brandXSvg } from '../src/bloxwap/brand.ts';

const pngOptions = { compressionLevel: 9, palette: false, effort: 10 };
const icon = brandIconSvg({ size: 512 });
await writeFile('public/icon.svg', icon);
for (const size of [192, 512]) await sharp(Buffer.from(icon)).resize(size, size).png(pngOptions).toFile(`public/icon-${size}.png`);
await sharp(Buffer.from(icon)).resize(180, 180).png(pngOptions).toFile('public/apple-touch-icon.png');
const tray = brandXSvg({ color: '#ffffff', size: 32 });
await sharp(Buffer.from(tray)).png(pngOptions).toFile('public/trayTemplate.png');
