import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildMacOS, bundleMetadata, execute, executeAsync, macOSBuildPlan, main as macosMain, metadataPlist, swiftArguments, verifyDiskImage, verifyMacOSBundle } from './macos-build.mjs';

const catalog = JSON.parse(await readFile(new URL('../config/assets.json', import.meta.url), 'utf8'));

test('disk image verification retries only temporary resource errors and still requires verification to succeed', async () => {
  const calls = [];
  const waits = [];
  const reports = [];
  const transient = new Error('hdiutil: verify failed - Resource temporarily unavailable');
  const result = await verifyDiskImage('/output/bitcoin.dmg', {
    run: (command, args) => {
      calls.push([command, args]);
      if (calls.length < 3) throw transient;
      return 'verified';
    },
    pause: async (milliseconds) => { waits.push(milliseconds); },
    report: (message) => { reports.push(message); },
  });
  assert.equal(result, 'verified');
  assert.deepEqual(calls, Array.from({ length: 3 }, () => ['hdiutil', ['verify', '/output/bitcoin.dmg']]));
  assert.deepEqual(waits, [1000, 2000]);
  assert.equal(reports.length, 2);
  assert.ok(reports.every((message) => message.includes(transient.message)));

  let attempts = 0;
  const exhaustedWaits = [];
  await assert.rejects(verifyDiskImage('/output/busy.dmg', {
    run: () => { attempts++; throw transient; },
    pause: async (milliseconds) => { exhaustedWaits.push(milliseconds); },
    report: () => {},
  }), (error) => error === transient);
  assert.equal(attempts, 4);
  assert.deepEqual(exhaustedWaits, [1000, 2000, 4000]);

  const corrupt = new Error('hdiutil: verify failed - image data corrupted');
  await assert.rejects(verifyDiskImage('/output/corrupt.dmg', {
    run: () => { throw corrupt; },
    pause: () => assert.fail('Permanent verification failures must not retry.'),
    report: () => assert.fail('Permanent verification failures must not retry.'),
  }), (error) => error === corrupt);
});

test('all Mac editions use distinct plugin classes and bundles while preserving public artifact identities', () => {
  const principalClasses = new Set();
  const bundles = new Set();
  for (const asset of catalog) {
    for (const arch of ['arm64', 'x64']) {
      const plan = macOSBuildPlan({ asset: asset.symbol, arch });
      assert.equal(plan.kind, 'screensaver');
      assert.equal(plan.moduleName, `Bloxwap${asset.symbol}Screensaver`);
      assert.equal(plan.principalClass, `${plan.moduleName}.BloxwapScreenSaverView`);
      assert.ok(plan.bundle.endsWith(`/${asset.slug}-macos-${arch}/Bloxwap ${asset.name} Screensaver.saver`.replaceAll('/', path.sep)));
      assert.equal(bundleMetadata(plan).NSPrincipalClass, plan.principalClass);
      assert.equal(bundleMetadata(plan).BloxwapAssetSymbol, asset.symbol);
      assert.equal(bundleMetadata(plan).CFBundlePackageType, 'BNDL');
      assert.equal(bundleMetadata(plan).LSMinimumSystemVersion, '13.0');
      assert.equal(bundleMetadata(plan).CFBundleExecutable, `bloxwap-screensaver-${asset.slug}`);
      principalClasses.add(plan.principalClass);
      assert.ok(!bundles.has(plan.bundle));
      bundles.add(plan.bundle);
    }
  }
  assert.equal(principalClasses.size, 4);
  assert.equal(bundles.size, 8);
});

test('Swift compile plan produces a Mach-O bundle for the exact public architecture and edition module', () => {
  for (const [arch, target] of [['arm64', 'arm64'], ['x64', 'x86_64']]) {
    const plan = macOSBuildPlan({ asset: 'SOL', arch });
    const args = swiftArguments(plan, '/SDK/MacOSX.sdk', ['/source/ScreenSaverView.swift']);
    const following = (flag) => args[args.indexOf(flag) + 1];
    assert.equal(following('-target'), `${target}-apple-macosx13.0`);
    assert.equal(following('-module-name'), 'BloxwapSOLScreensaver');
    assert.equal(following('-sdk'), '/SDK/MacOSX.sdk');
    assert.equal(following('-module-cache-path'), plan.moduleCacheDirectory);
    assert.equal(plan.moduleCacheDirectory, macOSBuildPlan({ asset: 'BTC', arch }).moduleCacheDirectory);
    assert.notEqual(plan.workDirectory, macOSBuildPlan({ asset: 'BTC', arch }).workDirectory);
    assert.equal(following('-Xlinker'), '-bundle');
    assert.ok(args.includes('-dead_strip'));
    assert.ok(args.includes('-x'));
    assert.equal(following('-o'), plan.binary);
    for (const framework of ['ScreenSaver', 'AppKit', 'WebKit']) assert.ok(args.includes(framework));
    assert.ok(!args.some((argument) => argument.includes('Electron')));
  }
  assert.throws(() => macOSBuildPlan({ platform: 'windows', arch: 'x64' }), /only built for macos/);
  assert.throws(() => macOSBuildPlan({ asset: 'BTC', arch: 'ia32' }), /Unsupported desktop target/);
});

test('native Mac metadata is independent of Electron and XML-escapes bundle strings', async (t) => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), 'bloxwap-native-config-'));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));
  await mkdir(path.join(projectRoot, 'config'));
  await writeFile(path.join(projectRoot, 'package.json'), JSON.stringify({ version: '0.2.0-preview.1' }));
  await writeFile(path.join(projectRoot, 'config/assets.json'), JSON.stringify(catalog));
  const plan = macOSBuildPlan({ projectRoot, asset: 'HYPE', arch: 'arm64' });
  const metadata = bundleMetadata(plan);
  assert.equal(metadata.BloxwapReleaseVersion, '0.2.0-preview.1');
  assert.equal(metadata.CFBundleShortVersionString, '0.2.0');
  assert.equal(metadata.CFBundleVersion, '0.2.0');
  assert.equal(plan.electronVersion, undefined);
  const plist = metadataPlist({ ...metadata, Example: 'A & B <C> "D"', Boolean: true, BooleanFalse: false });
  assert.match(plist, /A &amp; B &lt;C&gt; &quot;D&quot;/);
  assert.match(plist, /<true\/>/);
  assert.match(plist, /<false\/>/);
  assert.match(plist, /<string>BNDL<\/string>/);
});

test('execute, verifyMacOSBundle, buildMacOS, and CLI guard enforce native bundle integrity', async (t) => {
  // Spawn error handling without spawning real Node child processes.
  assert.throws(() => execute('/nonexistent-binary-bloxwap-test', []), /ENOENT/);
  await assert.rejects(executeAsync('/nonexistent-binary-bloxwap-test', []), /ENOENT/);

  // Create a self-contained project fixture for buildMacOS + verifyMacOSBundle.
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), 'bloxwap-macos-build-'));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));
  for (const dir of ['config', 'dist/assets', 'dist/brand', 'native/macos']) {
    await mkdir(path.join(projectRoot, dir), { recursive: true });
  }
  await writeFile(path.join(projectRoot, 'package.json'), JSON.stringify({ version: '0.2.0' }));
  await writeFile(path.join(projectRoot, 'config/assets.json'), JSON.stringify(catalog));
  await writeFile(path.join(projectRoot, 'native/macos/View.swift'), '// swift');
  await writeFile(path.join(projectRoot, 'dist/index.html'), '<script src="./assets/index.js"></script>');
  await writeFile(path.join(projectRoot, 'dist/assets/index.js'), '/* js */');
  await writeFile(path.join(projectRoot, 'dist/third-party-notices.txt'), 'notices');
  for (const file of ['sw.js', 'workbox-1234.js', 'manifest.webmanifest', 'manifest-btc.webmanifest', 'icon-512.png', 'icon-192.png', 'apple-touch-icon.png', 'icon.svg', 'trayTemplate.png']) {
    await writeFile(path.join(projectRoot, 'dist', file), 'web-only');
  }
  for (const file of ['InstallDialog-1234.js', 'workbox-window.prod.es5-1234.js', 'virtual_pwa-register-1234.js']) {
    await writeFile(path.join(projectRoot, 'dist/assets', file), 'web-only');
  }
  for (const file of ['BTC.svg', 'SOL.svg', 'BloxwapSans-Variable.latin.woff2', 'BloxwapSans-Variable.other.woff2', 'BloxwapMono-Variable.latin.woff2', 'SpaceGrotesk-Bold.woff2', 'Bloxwap-OFL.txt']) {
    await writeFile(path.join(projectRoot, 'dist/brand', file), 'asset');
  }

  // Host guard & missing dist/swift errors.
  await assert.rejects(buildMacOS({ projectRoot, asset: 'BTC', arch: 'arm64' }, { host: 'linux' }), /require a macOS build host/);
  await rm(path.join(projectRoot, 'dist/index.html'));
  await assert.rejects(buildMacOS({ projectRoot, asset: 'BTC', arch: 'arm64' }, { host: 'darwin' }), /Missing dist\/index\.html/);
  await writeFile(path.join(projectRoot, 'dist/index.html'), '<script src="./assets/index.js"></script>');
  await rm(path.join(projectRoot, 'native/macos/View.swift'));
  await assert.rejects(buildMacOS({ projectRoot, asset: 'BTC', arch: 'arm64' }, { host: 'darwin' }), /No native screen saver Swift sources/);
  await writeFile(path.join(projectRoot, 'native/macos/View.swift'), '// swift');

  const plan = macOSBuildPlan({ projectRoot, asset: 'BTC', arch: 'arm64' });
  const commands = [];
  const fakeRun = (command, args) => {
    commands.push(command);
    if (command === 'xcrun' && args[0] === '--show-sdk-path') return '/SDK/MacOSX.sdk';
    if (command === 'xcrun' && args[0] === 'swiftc') {
      writeFileSync(args[args.indexOf('-o') + 1], 'mach-o');
      return '';
    }
    if (command === 'plutil') return JSON.stringify(bundleMetadata(plan));
    if (command === 'xcrun' && args[0] === 'lipo') return 'arm64';
    if (command === 'xcrun' && args[0] === 'otool') return 'MH_MAGIC_64 ARM64 BUNDLE';
    return '';
  };

  // Full archive build (dir: false) invoking packageArtifacts (parallel ZIP + DMG) & sign callback.
  let diskVerified = false;
  const built = await buildMacOS(
    { projectRoot, asset: 'BTC', arch: 'arm64', channel: 'preview' },
    {
      host: 'darwin',
      run: fakeRun,
      verifyDisk: async () => { diskVerified = true; return 'ok'; },
      sign: async ({ packageArtifacts }) => ({ files: await packageArtifacts(), signed: false, notarized: false }),
    },
  );
  assert.equal(built.kind, 'screensaver');
  assert.equal(built.files.length, 2);
  assert.equal(diskVerified, true);
  assert.ok(commands.includes('ditto') && commands.includes('unzip') && commands.includes('hdiutil'));
  // Unreachable PWA, desktop-only, InstallDialog, and other-edition files are excluded from native bundles.
  for (const omitted of [
    'dist/sw.js', 'dist/workbox-1234.js', 'dist/manifest.webmanifest', 'dist/manifest-btc.webmanifest',
    'dist/icon-512.png', 'dist/icon-192.png', 'dist/apple-touch-icon.png', 'dist/icon.svg', 'dist/trayTemplate.png',
    'dist/assets/InstallDialog-1234.js', 'dist/assets/workbox-window.prod.es5-1234.js', 'dist/assets/virtual_pwa-register-1234.js',
    'dist/brand/SOL.svg', 'dist/brand/SpaceGrotesk-Bold.woff2', 'dist/brand/Bloxwap-OFL.txt',
  ]) {
    await assert.rejects(readFile(path.join(plan.resources, omitted)), { code: 'ENOENT' }, `Native bundle must exclude ${omitted}`);
  }

  // Unpacked build (dir: true) skips packageArtifacts and handles omitted files.
  const unpacked = await buildMacOS(
    { projectRoot, asset: 'BTC', arch: 'arm64', channel: 'preview', dir: true },
    {
      host: 'darwin',
      run: fakeRun,
      sign: async ({ packageArtifacts }) => {
        assert.equal(packageArtifacts, undefined);
        return { signed: false, notarized: false };
      },
    },
  );
  assert.deepEqual(unpacked.files, []);

  // verifyMacOSBundle negative guards.
  await assert.rejects(verifyMacOSBundle(plan, (cmd, args) => (cmd === 'xcrun' && args[0] === 'otool' ? 'DYLIB' : fakeRun(cmd, args))), /Mach-O bundle/);
  const editionPath = path.join(plan.resources, 'edition.json');
  const editionBackup = await readFile(editionPath, 'utf8');
  await writeFile(editionPath, JSON.stringify({ symbol: 'SOL', name: 'Solana', slug: 'solana' }));
  await assert.rejects(verifyMacOSBundle(plan, fakeRun), /edition metadata does not match/);
  await writeFile(editionPath, editionBackup);

  // Symlink inside bundle rejected.
  const linkPath = path.join(plan.resources, 'bad-link');
  await symlink(editionPath, linkPath);
  await assert.rejects(verifyMacOSBundle(plan, fakeRun), /unexpected symbolic link/);
  await rm(linkPath);

  // Electron/node_modules contamination rejected.
  await mkdir(path.join(plan.resources, 'node_modules'), { recursive: true });
  await writeFile(path.join(plan.resources, 'node_modules/pkg.js'), 'x');
  await assert.rejects(verifyMacOSBundle(plan, fakeRun), /must not contain Electron/);
  await rm(path.join(plan.resources, 'node_modules'), { recursive: true, force: true });

  // Missing required file rejected.
  await rm(path.join(plan.resources, 'dist/third-party-notices.txt'));
  await assert.rejects(verifyMacOSBundle(plan, fakeRun), /missing Contents\/Resources\/dist\/third-party-notices\.txt/);
  await writeFile(path.join(plan.resources, 'dist/third-party-notices.txt'), 'notices');

  // HTML referencing missing asset rejected; missing renderer JS rejected.
  await rm(path.join(plan.resources, 'dist/assets/index.js'));
  await assert.rejects(verifyMacOSBundle(plan, fakeRun), /references a missing file/);
  await writeFile(path.join(plan.resources, 'dist/index.html'), '<!doctype html>');
  await assert.rejects(verifyMacOSBundle(plan, fakeRun), /missing renderer JavaScript/);

  // main() with injected runner, default lazy-loaded buildDesktop runner (--dry-run), and platform guard.
  const received = [];
  await macosMain(['--asset', 'SOL'], async (argv) => { received.push(argv); });
  await macosMain(['--platform', 'macos', '--asset', 'ETH'], async (argv) => { received.push(argv); });
  assert.deepEqual(received, [['--asset', 'SOL', '--platform', 'macos'], ['--platform', 'macos', '--asset', 'ETH']]);
  const logged = [];
  t.mock.method(console, 'log', (line) => { logged.push(String(line)); });
  await macosMain(['--asset', 'BTC', '--arch', 'arm64', '--dry-run']);
  t.mock.restoreAll();
  assert.match(logged.join('\n'), /"kind": "screensaver"/);
  await assert.rejects(macosMain(['--platform', 'windows']), /only builds native Mac screen savers/);
  assert.equal(macOSBuildPlan(null).asset.symbol, 'BTC');
  for (const bad of [null, undefined, 123]) {
    assert.throws(() => metadataPlist(bad), (err) => !(err instanceof TypeError) && /Invalid bundle metadata/.test(err.message));
  }
});
