import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { finished } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { isMainModule, runMain } from './lib/cli.mjs';
import { artifactNames, desktopConfig, desktopOptions, nativePlatform, parseDesktopArgs, SUPPORTED_ARCHITECTURES } from './lib/desktop-config.cjs';
import { main as stageMain, stageDesktop } from './stage-desktop.mjs';
import { buildDesktop } from './desktop-build.mjs';

const require = createRequire(import.meta.url);
const afterPack = require('./verify-desktop.cjs');
const { verifyDesktopArchive } = afterPack;
const asar = createRequire(require.resolve('app-builder-lib'))('@electron/asar');

const catalog = JSON.parse(await readFile(new URL('../config/assets.json', import.meta.url), 'utf8'));

async function createFinishedArchive(source, archive) {
  // ASAR 3 resolves after calling out.end(), before its buffered writes finish.
  // Await the returned writable before reading or replacing the real archive.
  await finished(await asar.createPackage(source, archive));
}

test('every supported edition/architecture has a unique artifact, application identity, and staging directory', () => {
  const artifacts = new Set();
  const stages = new Set();
  const appIds = new Set();
  for (const asset of catalog) {
    for (const [platform, architectures] of Object.entries(SUPPORTED_ARCHITECTURES)) {
      for (const arch of architectures) {
        const options = desktopOptions({ asset: asset.symbol, platform, arch }, {});
        if (platform === 'macos') {
          assert.throws(() => desktopConfig(options, {}), /native \.saver bundle/);
        } else {
          const config = desktopConfig(options, {});
          assert.equal(config.extraMetadata.screensaverAsset, asset.symbol);
          assert.equal(config.appId, `com.bloxwap.screensaver.${asset.slug}`);
          assert.equal(config.productName, `Bloxwap ${asset.name} Screensaver`);
          assert.equal(config.directories.app, options.stageDirectory);
          assert.ok(config.files.includes('desktop/edition.json'));
          assert.deepEqual(config.electronLanguages, ['en-US']);
          assert.equal(config.mac, undefined);
        }
        assert.ok(!stages.has(options.stageDirectory));
        stages.add(options.stageDirectory);
        appIds.add(options.appId);
        for (const filename of artifactNames(options)) {
          assert.ok(filename.startsWith(`bloxwap-screensaver-${asset.slug}-${options.version}-${platform}-${arch}.`));
          assert.ok(!artifacts.has(filename), `Collision: ${filename}`);
          artifacts.add(filename);
        }
      }
    }
  }
  assert.equal(stages.size, 16);
  assert.equal(artifacts.size, 28);
  assert.equal(appIds.size, 4);
});

test('unsupported targets and malformed options fail instead of silently building Bitcoin or another architecture', () => {
  assert.throws(() => desktopOptions({ asset: 'DOGE', platform: 'macos', arch: 'arm64' }, {}), /Unknown screensaver asset/);
  assert.throws(() => desktopOptions({ asset: '../../btc', platform: 'macos', arch: 'arm64' }, {}), /Unknown screensaver asset/);
  assert.throws(() => desktopOptions({ asset: 'BTC', platform: 'windows', arch: 'arm64' }, {}), /Unsupported desktop target/);
  assert.throws(() => desktopOptions({ asset: 'BTC', platform: 'linux', arch: 'ia32' }, {}), /Unsupported desktop target/);
  assert.throws(() => parseDesktopArgs(['--asset']), /Missing value/);
  assert.throws(() => parseDesktopArgs(['--asset', '--arch', 'x64']), /Missing value/);
  assert.throws(() => parseDesktopArgs(['--asset', 'BTC', '--asset', 'SOL']), /Duplicate/);
  assert.throws(() => parseDesktopArgs(['--publish', 'always']), /Unknown/);
  assert.deepEqual(parseDesktopArgs(['--asset=SOL', '--arch', 'x64', '--dir', '--skip-build']), { asset: 'SOL', arch: 'x64', dir: true, skipBuild: true });
});

test('Windows preview and stable configuration have explicit signing policies', () => {
  const input = { asset: 'BTC', platform: 'windows', arch: 'x64' };
  const preview = desktopConfig({ ...input, channel: 'preview' }, {});
  assert.equal(preview.win.forceCodeSigning, false);
  assert.equal(preview.nsis.differentialPackage, false);
  const stable = desktopConfig({ ...input, channel: 'stable' }, {});
  assert.equal(stable.win.forceCodeSigning, true);
  assert.equal(stable.nsis.differentialPackage, false);
  assert.deepEqual(stable.win.signtoolOptions.signingHashAlgorithms, ['sha256']);
  assert.equal(stable.win.signtoolOptions.rfc3161TimeStampServer, 'https://timestamp.digicert.com');

  const linuxInput = { asset: 'BTC', platform: 'linux', arch: 'x64' };
  assert.equal(desktopConfig({ ...linuxInput, channel: 'preview' }, {}).deb, undefined);
  assert.deepEqual(desktopConfig({ ...linuxInput, channel: 'preview' }, { SCREENSAVER_FAST_DEB_COMPRESSION: '1' }).deb, { compression: 'gz' });
  assert.equal(desktopConfig({ ...linuxInput, channel: 'stable' }, { SCREENSAVER_FAST_DEB_COMPRESSION: '1' }).deb, undefined);
});

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bloxwap-desktop-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const name of ['config', 'dist', 'desktop', 'apps/docs', 'node_modules']) await mkdir(path.join(root, name), { recursive: true });
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ version: '1.2.3', repository: 'https://github.com/bloxwap/screensaver', devDependencies: { electron: '45.0.0', forbidden: '1.0.0' }, dependencies: { forbidden: '1.0.0' } }));
  await writeFile(path.join(root, 'config/assets.json'), JSON.stringify(catalog));
  await writeFile(path.join(root, 'dist/index.html'), '<!doctype html><title>Shared renderer</title>');
  await writeFile(path.join(root, 'dist/third-party-notices.txt'), 'Bundled dependency notices');
  await writeFile(path.join(root, 'desktop/main.cjs'), 'require("electron");');
  await writeFile(path.join(root, 'desktop/idle.test.cjs'), 'throw new Error("must not ship");');
  await writeFile(path.join(root, 'desktop/edition.json'), '{"symbol":"WRONG"}');
  await writeFile(path.join(root, 'apps/docs/index.html'), 'must not ship');
  await writeFile(path.join(root, 'node_modules/forbidden'), 'must not ship');
  return root;
}

test('staging writes immutable edition metadata without dependencies/docs and does not erase another edition', async (t) => {
  const projectRoot = await fixture(t);
  const bitcoin = await stageDesktop({ projectRoot, asset: 'BTC', platform: 'linux', arch: 'x64' });
  const solana = await stageDesktop({ projectRoot, asset: 'SOL', platform: 'windows', arch: 'x64' });
  const [btc, sol] = await Promise.all([bitcoin, solana].map(async (options) => ({
    edition: JSON.parse(await readFile(path.join(options.stageDirectory, 'desktop/edition.json'), 'utf8')),
    package: JSON.parse(await readFile(path.join(options.stageDirectory, 'package.json'), 'utf8')),
    rootFiles: await readdir(options.stageDirectory),
    desktopFiles: await readdir(path.join(options.stageDirectory, 'desktop')),
  })));
  assert.deepEqual(btc.edition, { symbol: 'BTC', name: 'Bitcoin', slug: 'bitcoin' });
  assert.deepEqual(sol.edition, { symbol: 'SOL', name: 'Solana', slug: 'solana' });
  for (const staged of [btc, sol]) {
    assert.deepEqual(staged.rootFiles.sort(), ['desktop', 'dist', 'package.json']);
    assert.ok(!staged.desktopFiles.some((name) => name.endsWith('.test.cjs')));
    assert.equal(staged.package.dependencies, undefined);
    assert.equal(staged.package.devDependencies, undefined);
    assert.equal(staged.package.workspaces, undefined);
    assert.equal(staged.package.version, '1.2.3');
    assert.equal(staged.package.screensaverAsset, staged.edition.symbol);
  }
  // Rebuilding one edition must remove its stale staged files while preserving the other.
  await writeFile(path.join(bitcoin.stageDirectory, 'stale-file'), 'old');
  await stageDesktop({ projectRoot, asset: 'BTC', platform: 'linux', arch: 'x64' });
  assert.ok(!(await readdir(bitcoin.stageDirectory)).includes('stale-file'));
  assert.equal(JSON.parse(await readFile(path.join(solana.stageDirectory, 'desktop/edition.json'), 'utf8')).symbol, 'SOL');
});

test('staging refuses a missing renderer instead of packaging an empty app', async (t) => {
  const projectRoot = await fixture(t);
  await assert.rejects(stageDesktop({ projectRoot, asset: 'BTC', platform: 'macos', arch: 'arm64' }), /native \.saver bundle/);
  await rm(path.join(projectRoot, 'dist/index.html'));
  await assert.rejects(stageDesktop({ projectRoot, asset: 'ETH', platform: 'linux', arch: 'x64' }), /Missing dist\/index.html/);
});

test('post-pack verification accepts Windows/POSIX archive listings and rejects wrong editions or missing renderer files', async (t) => {
  const projectRoot = await fixture(t);
  await mkdir(path.join(projectRoot, 'dist/brand'), { recursive: true });
  await mkdir(path.join(projectRoot, 'dist/assets'), { recursive: true });
  await writeFile(path.join(projectRoot, 'dist/index.html'), '<!doctype html><script src="./assets/index.js"></script>');
  for (const name of ['preload.cjs', 'edition.cjs', 'idle.cjs']) await writeFile(path.join(projectRoot, 'desktop', name), '// fixture');
  for (const name of ['trayTemplate.png', 'brand/ETH.svg', 'brand/BTC.svg', 'brand/BloxwapSans-Variable.latin.woff2', 'brand/BloxwapSans-Variable.other.woff2', 'brand/BloxwapMono-Variable.latin.woff2', 'brand/SpaceGrotesk-Bold.woff2', 'brand/Bloxwap-OFL.txt', 'assets/index.js', 'assets/InstallDialog-1234.js', 'assets/workbox-window.prod.es5-1234.js', 'assets/virtual_pwa-register-1234.js', 'sw.js', 'workbox-1234.js', 'manifest.webmanifest', 'icon-512.png', 'icon-192.png', 'apple-touch-icon.png', 'icon.svg']) await writeFile(path.join(projectRoot, 'dist', name), 'fixture');
  const options = await stageDesktop({ projectRoot, asset: 'ETH', platform: 'linux', arch: 'x64' });
  const archive = path.join(projectRoot, 'app.asar');
  await createFinishedArchive(options.stageDirectory, archive);
  assert.equal(verifyDesktopArchive(archive, options).asset, 'ETH');
  // Unreachable PWA and non-matching edition files are excluded from Electron staging while Settings assets stay.
  const stagedFiles = new Set(asar.listPackage(archive).map((file) => file.replaceAll('\\', '/').replace(/^\/+/, '')));
  assert.ok(stagedFiles.has('dist/assets/InstallDialog-1234.js'));
  assert.ok(stagedFiles.has('dist/brand/SpaceGrotesk-Bold.woff2'));
  for (const omitted of [
    'dist/sw.js', 'dist/workbox-1234.js', 'dist/manifest.webmanifest', 'dist/icon-512.png',
    'dist/icon-192.png', 'dist/apple-touch-icon.png', 'dist/icon.svg', 'dist/brand/BTC.svg',
    'dist/brand/Bloxwap-OFL.txt', 'dist/assets/workbox-window.prod.es5-1234.js', 'dist/assets/virtual_pwa-register-1234.js',
  ]) {
    assert.ok(!stagedFiles.has(omitted), `Desktop archive must exclude ${omitted}`);
  }

  // Exercise both ASAR host formats on every runner, so macOS/Linux tests also
  // catch Windows-only separator regressions while still reading a real archive.
  const listPackage = asar.listPackage.bind(asar);
  for (const separator of ['/', '\\']) {
    t.mock.method(asar, 'listPackage', (...args) => listPackage(...args).map((file) => file.replaceAll('\\', '/').replaceAll('/', separator)));
    assert.equal(verifyDesktopArchive(archive, options).asset, 'ETH');
    t.mock.restoreAll();
  }

  const editionFile = path.join(options.stageDirectory, 'desktop/edition.json');
  const original = await readFile(editionFile);
  await writeFile(editionFile, JSON.stringify({ symbol: 'BTC', name: 'Bitcoin', slug: 'bitcoin' }));
  await createFinishedArchive(options.stageDirectory, archive);
  assert.throws(() => verifyDesktopArchive(archive, options), /edition metadata does not match/);

  await writeFile(editionFile, original);
  await rm(path.join(options.stageDirectory, 'dist/assets/index.js'));
  await createFinishedArchive(options.stageDirectory, archive);
  assert.throws(() => verifyDesktopArchive(archive, options), /references a missing file/);

  // Missing renderer JS without broken HTML reference.
  await rm(path.join(options.stageDirectory, 'dist/assets/InstallDialog-1234.js'));
  await writeFile(path.join(options.stageDirectory, 'dist/index.html'), '<!doctype html><title>Empty</title>');
  await createFinishedArchive(options.stageDirectory, archive);
  assert.throws(() => verifyDesktopArchive(archive, options), /no renderer JavaScript/);

  // Restore valid renderer and verify remaining guards: missing required file, forbidden files, metadata mismatch, dependencies.
  await writeFile(path.join(options.stageDirectory, 'dist/index.html'), '<!doctype html><script src="./assets/index.js"></script>');
  await writeFile(path.join(options.stageDirectory, 'dist/assets/index.js'), 'fixture');
  await rm(path.join(options.stageDirectory, 'dist/trayTemplate.png'));
  await createFinishedArchive(options.stageDirectory, archive);
  assert.throws(() => verifyDesktopArchive(archive, options), /missing dist\/trayTemplate\.png/);

  await writeFile(path.join(options.stageDirectory, 'dist/trayTemplate.png'), 'fixture');
  await writeFile(path.join(options.stageDirectory, 'desktop/extra.test.cjs'), 'bad');
  await createFinishedArchive(options.stageDirectory, archive);
  assert.throws(() => verifyDesktopArchive(archive, options), /documentation, tests, or unbundled dependencies/);
  await rm(path.join(options.stageDirectory, 'desktop/extra.test.cjs'));

  const pkgPath = path.join(options.stageDirectory, 'package.json');
  const originalPkg = JSON.parse(await readFile(pkgPath, 'utf8'));
  await writeFile(pkgPath, JSON.stringify({ ...originalPkg, version: '9.9.9' }));
  await createFinishedArchive(options.stageDirectory, archive);
  assert.throws(() => verifyDesktopArchive(archive, options), /identity\/version does not match/);

  await writeFile(pkgPath, JSON.stringify({ ...originalPkg, dependencies: { foo: '1.0.0' } }));
  await createFinishedArchive(options.stageDirectory, archive);
  assert.throws(() => verifyDesktopArchive(archive, options), /must not include workspace or package dependencies/);

  // Restore valid archive and exercise afterPack hook for Linux layout, macOS rejection, and ID mismatch.
  await writeFile(pkgPath, JSON.stringify(originalPkg));
  const validOptions = desktopOptions({ asset: 'ETH', platform: 'linux', arch: 'x64' }, {});
  const realPkg = JSON.parse(await readFile(path.resolve('package.json'), 'utf8'));
  await writeFile(pkgPath, JSON.stringify({ ...originalPkg, version: realPkg.version }));
  const linuxOut = path.join(projectRoot, 'out-linux');
  await mkdir(path.join(linuxOut, 'resources'), { recursive: true });
  await createFinishedArchive(options.stageDirectory, path.join(linuxOut, 'resources/app.asar'));
  await afterPack({
    electronPlatformName: 'linux',
    appOutDir: linuxOut,
    packager: { config: { extraMetadata: { screensaverAsset: 'ETH' } }, appInfo: { id: validOptions.appId, productFilename: 'Bloxwap Ethereum Screensaver' } },
  });
  await assert.rejects(afterPack({
    electronPlatformName: 'darwin',
    appOutDir: linuxOut,
    packager: { config: { extraMetadata: { screensaverAsset: 'ETH' } }, appInfo: { id: validOptions.appId, productFilename: 'Bloxwap Ethereum Screensaver' } },
  }), /native \.saver bundle/);
  await assert.rejects(afterPack({
    electronPlatformName: 'linux',
    appOutDir: linuxOut,
    packager: { config: { extraMetadata: { screensaverAsset: 'ETH' } }, appInfo: { id: 'com.wrong.id', productFilename: 'Wrong' } },
  }), /application ID differs/);
});

function isolateDesktopEnv(t) {
  const savedEnv = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
    Object.assign(process.env, savedEnv);
  });
  for (const key of Object.keys(process.env)) {
    if (/^(?:SCREENSAVER_|(?:WIN_)?CSC_|APPLE_|AZURE_)/.test(key)) delete process.env[key];
  }
}

test('desktop-config defaults, platform mapping, version validation, and stage-desktop CLI', async (t) => {
  isolateDesktopEnv(t);
  assert.equal(nativePlatform('darwin'), 'macos');
  assert.equal(nativePlatform('win32'), 'windows');
  assert.equal(nativePlatform('linux'), 'linux');
  assert.throws(() => nativePlatform('freebsd'), /Unsupported desktop build host/);

  // Defaults from process/environment and asset object form.
  const hostPlatform = nativePlatform();
  const defaults = SUPPORTED_ARCHITECTURES[hostPlatform]?.includes(process.arch)
    ? desktopOptions()
    : desktopOptions({ platform: 'linux', arch: 'x64' }, {});
  assert.equal(defaults.asset.symbol, 'BTC');
  assert.equal(defaults.channel, 'preview');
  const fromObject = desktopOptions({ asset: { symbol: 'SOL' }, platform: 'linux', arch: 'x64' }, {});
  assert.equal(fromObject.asset.symbol, 'SOL');
  const fromEnv = desktopOptions({}, { SCREENSAVER_ASSET: 'ETH', SCREENSAVER_PLATFORM: 'linux', SCREENSAVER_ARCH: 'x64', SCREENSAVER_RELEASE_CHANNEL: 'stable' });
  assert.equal(fromEnv.asset.symbol, 'ETH');
  assert.equal(fromEnv.channel, 'stable');
  assert.equal(desktopConfig({ asset: 'ETH', platform: 'linux', arch: 'x64' }, {}).appId, 'com.bloxwap.screensaver.ethereum');
  assert.throws(() => desktopOptions({ asset: 'BTC', platform: 'linux', arch: 'x64', channel: 'nightly' }, {}), /Unsupported desktop release channel/);

  // Invalid package version and unpinned Electron version validation.
  const badRoot = await fixture(t);
  await writeFile(path.join(badRoot, 'package.json'), JSON.stringify({ version: 'not-semver', devDependencies: { electron: '45.0.0' } }));
  assert.throws(() => desktopOptions({ projectRoot: badRoot, platform: 'linux', arch: 'x64' }, {}), /valid release version/);
  await writeFile(path.join(badRoot, 'package.json'), JSON.stringify({ version: '1.2.3', devDependencies: { electron: '^45.0.0' } }));
  assert.throws(() => desktopOptions({ projectRoot: badRoot, platform: 'linux', arch: 'x64' }, {}), /Pin the Electron devDependency/);

  // stage-desktop main() success and failure paths in-process.
  const goodRoot = await fixture(t);
  const staged = await stageMain(['--asset', 'BTC', '--platform', 'linux', '--arch', 'x64'], { projectRoot: goodRoot });
  assert.equal(staged.asset.symbol, 'BTC');
  await assert.rejects(stageMain(['--platform', 'macos', '--arch', 'arm64']), /native \.saver bundle/);

  // cli.mjs runMain / isMainModule coverage (matching, non-matching, missing entry, Error & non-Error rejections).
  const fakeEntry = path.resolve('scripts/stage-desktop.mjs');
  const fakeUrl = pathToFileURL(fakeEntry).href;
  assert.equal(isMainModule(fakeUrl, undefined), false);
  assert.equal(isMainModule(fakeUrl, path.resolve('scripts/other.mjs')), false);
  assert.equal(isMainModule(fakeUrl, fakeEntry), true);
  assert.equal(await runMain(fakeUrl, () => { throw new Error('must not run'); }, path.resolve('scripts/other.mjs')), false);
  let ran = false;
  assert.equal(await runMain(fakeUrl, async () => { ran = true; }, fakeEntry), true);
  assert.equal(ran, true);
  const prevExitCode = process.exitCode;
  t.after(() => { process.exitCode = prevExitCode; });
  assert.equal(await runMain(fakeUrl, async () => { throw new Error('cli error'); }, fakeEntry), true);
  assert.equal(process.exitCode, 1);
  process.exitCode = 0;
  assert.equal(await runMain(fakeUrl, async () => { throw 'plain string failure'; }, fakeEntry), true);
  assert.equal(process.exitCode, 1);
  process.exitCode = prevExitCode;
});

test('desktop-build orchestrates help, dry-run, renderer builds, macOS native builds, and Electron packaging', async (t) => {
  isolateDesktopEnv(t);

  await buildDesktop(['--help']);
  await buildDesktop(['--asset', 'BTC', '--platform', 'linux', '--arch', 'x64', '--dry-run']);
  await buildDesktop(['--asset', 'BTC', '--platform', 'macos', '--arch', 'arm64', '--dry-run']);

  await assert.rejects(buildDesktop(['--asset', 'BTC', '--platform', 'linux', '--arch', 'x64'], { hostPlatform: 'macos' }), /native linux runner/);

  // Renderer build error paths: spawn error, non-zero exit, npm_execpath vs npm/npm.cmd.
  delete process.env.npm_execpath;
  await assert.rejects(
    buildDesktop(['--asset', 'BTC', '--platform', 'macos', '--arch', 'arm64'], { hostPlatform: 'macos', processPlatform: 'win32', run: () => ({ error: new Error('spawn fail') }) }),
    /spawn fail/,
  );
  await assert.rejects(
    buildDesktop(['--asset', 'BTC', '--platform', 'macos', '--arch', 'arm64'], { hostPlatform: 'macos', processPlatform: 'darwin', run: () => ({ status: 2 }) }),
    /exit code 2/,
  );
  await assert.rejects(
    buildDesktop(['--asset', 'BTC', '--platform', 'macos', '--arch', 'arm64'], { hostPlatform: 'macos', processPlatform: 'darwin', run: () => ({ status: null }) }),
    /exit code unknown/,
  );

  // macOS path with JS npm_execpath (npm) and binary npm_execpath (bun), with buildMac injected.
  process.env.npm_execpath = '/fake/npm-cli.js';
  process.env.CSC_LINK = 'secret-removed-in-preview';
  let macCalled = false;
  const runCalls = [];
  await buildDesktop(['--asset', 'BTC', '--platform', 'macos', '--arch', 'arm64', '--dir'], {
    hostPlatform: 'macos',
    run: (command, args) => { runCalls.push([command, args]); return { status: 0 }; },
    buildMac: async (opts) => { macCalled = opts.dir === true; },
  });
  assert.equal(macCalled, true);
  assert.deepEqual(runCalls[0], [process.execPath, ['/fake/npm-cli.js', 'run', 'build']]);

  process.env.npm_execpath = '/fake/bin/bun';
  await buildDesktop(['--asset', 'BTC', '--platform', 'macos', '--arch', 'arm64', '--dir'], {
    hostPlatform: 'macos',
    run: (command, args) => { runCalls.push([command, args]); return { status: 0 }; },
    buildMac: async () => {},
  });
  assert.deepEqual(runCalls[1], ['/fake/bin/bun', ['run', 'build']]);

  // Linux/Windows Electron packaging path with --skip-build and injected stage + packager.
  let staged = false;
  let packed = false;
  await buildDesktop(['--asset', 'SOL', '--platform', 'linux', '--arch', 'x64', '--skip-build'], {
    hostPlatform: 'linux',
    stage: async () => { staged = true; },
    packager: {
      Arch: { x64: 'x64' },
      Platform: { LINUX: { createTarget: (target, arch) => ({ target, arch }) }, WINDOWS: { createTarget: () => ({}) } },
      build: async ({ targets }) => { packed = targets.target === null && targets.arch === 'x64'; },
    },
  });
  assert.equal(staged, true);
  assert.equal(packed, true);
  await buildDesktop(['--asset', 'SOL', '--platform', 'linux', '--arch', 'x64', '--skip-build', '--dir'], {
    hostPlatform: 'linux',
    stage: async () => {},
    packager: {
      Arch: { x64: 'x64' },
      Platform: { LINUX: { createTarget: (target, arch) => ({ target, arch }) }, WINDOWS: { createTarget: () => ({}) } },
      build: async ({ targets }) => { assert.equal(targets.target, 'dir'); },
    },
  });

  // Unknown CLI option fails in-process without spawning a child Node process.
  await assert.rejects(buildDesktop(['--unknown']), /Unknown desktop build option/);
});

test('desktop-config rejects Object.prototype platform keys and handles null/malformed asset inputs cleanly', () => {
  for (const key of ['toString', '__proto__', 'constructor', 'valueOf']) {
    assert.throws(() => nativePlatform(key), (err) => !(err instanceof TypeError) && /Unsupported desktop build host/.test(err.message));
    assert.throws(
      () => desktopOptions({ asset: 'BTC', platform: key, arch: 'x64' }, {}),
      (err) => !(err instanceof TypeError) && /Unsupported desktop target/.test(err.message),
    );
    assert.throws(
      () => artifactNames({ platform: key, artifactPrefix: 'test' }),
      (err) => !(err instanceof TypeError) && /Unsupported desktop platform/.test(err.message),
    );
  }
  assert.throws(() => desktopOptions({ asset: null }, {}), (err) => !(err instanceof TypeError) && /Unknown screensaver asset/.test(err.message));
  assert.throws(() => desktopOptions({ asset: {} }, {}), (err) => !(err instanceof TypeError) && /Unknown screensaver asset/.test(err.message));
  assert.throws(() => desktopOptions({ asset: { symbol: Object.create(null) } }, {}), (err) => !(err instanceof TypeError) && /Unknown screensaver asset/.test(err.message));
  assert.equal(desktopOptions(null, { SCREENSAVER_PLATFORM: 'linux', SCREENSAVER_ARCH: 'x64' }).asset.symbol, 'BTC');
  for (const badArgs of [null, undefined, [null], ['--asset', null]]) {
    assert.throws(() => parseDesktopArgs(badArgs), (err) => !(err instanceof TypeError));
  }
});
