import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { validateManifest } from './lib/releases.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const docs = resolve(root, 'apps/docs');
const output = resolve(docs, 'out');
const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? '/screensaver';
if (basePath !== '' && (!basePath.startsWith('/') || basePath.endsWith('/') || basePath.includes('..'))) {
  throw new Error('NEXT_PUBLIC_BASE_PATH must be empty or a leading-slash path without a trailing slash.');
}

const env = { ...process.env, NEXT_PUBLIC_BASE_PATH: basePath, NEXT_TELEMETRY_DISABLED: '1' };

function spawnTask(command, args, cwd = root, children) {
  return new Promise((done, reject) => {
    const child = spawn(command, args, { cwd, stdio: 'inherit', env });
    children?.add(child);
    child.once('error', (error) => { children?.delete(child); reject(error); });
    child.once('close', (code, signal) => {
      children?.delete(child);
      if (code === 0) done();
      else reject(Object.assign(new Error(`${command} ${args.join(' ')} failed (${code ?? signal ?? 'unknown'})`), { exitCode: code ?? 1 }));
    });
  });
}

async function runParallel(tasks) {
  const children = new Set();
  try {
    await Promise.all(tasks.map(([command, args, cwd]) => spawnTask(command, args, cwd, children)));
  } catch (error) {
    for (const child of children) child.kill();
    throw error;
  }
}

const [catalog, release] = await Promise.all([
  readFile(resolve(root, 'config/assets.json'), 'utf8').then(JSON.parse),
  readFile(resolve(root, 'config/releases.json'), 'utf8').then((text) => validateManifest(JSON.parse(text))),
]);

// The website uses the canonical asset icons. The full renderer stays in preview/.
await mkdir(resolve(docs, 'public'), { recursive: true });
await Promise.all([
  ...catalog.map(async (asset) => {
    if (!/^brand\/[A-Z0-9]+\.svg$/.test(asset.icon)) throw new Error(`Invalid asset icon path: ${asset.icon}`);
    const destination = resolve(docs, 'public', asset.icon);
    await mkdir(dirname(destination), { recursive: true });
    await cp(resolve(root, 'public', asset.icon), destination);
  }),
  cp(resolve(root, 'public/icon-512.png'), resolve(docs, 'public/icon-512.png')),
  writeFile(resolve(docs, 'public/.nojekyll'), ''),
]);

const pmExecPath = process.env.npm_execpath;
const [pmCommand, pmPrefix] = pmExecPath
  ? /\.[cm]?js$/i.test(pmExecPath) ? [process.execPath, [pmExecPath]] : [pmExecPath, []]
  : [process.platform === 'win32' ? 'bun.exe' : 'bun', []];
await runParallel([
  [pmCommand, [...pmPrefix, 'run', 'build'], root],
  [pmCommand, [...pmPrefix, 'run', 'build'], docs],
]);

// Stage after the Next export so it cannot delete or rewrite the Vite application.
await rm(resolve(output, 'preview'), { recursive: true, force: true });
await Promise.all([
  cp(resolve(root, 'dist'), resolve(output, 'preview'), { recursive: true, dereference: true }),
  writeFile(resolve(output, 'releases.json'), `${JSON.stringify(release, null, 2)}\n`),
  writeFile(resolve(output, '_build.json'), `${JSON.stringify({ basePath, version: release.version, releaseTag: release.tag }, null, 2)}\n`),
  writeFile(resolve(output, '.nojekyll'), ''),
]);
await spawnTask(process.execPath, ['scripts/check-site.mjs'], root);
console.log(`Website ready: apps/docs/out → ${basePath || '/'}/`);
