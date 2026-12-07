import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildMacOS, bundleMetadata, execute, macOSBuildPlan, main as macosMain, metadataPlist, swiftArguments, verifyDiskImage, verifyMacOSBundle } from './macos-build.mjs';

const cliEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== 'NODE_V8_COVERAGE'));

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
    assert.equal(following('-Xlinker'), '-bundle');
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
  // execute() success (pipe + inherit null stdout), non-zero status, signal-killed unknown status, and spawn error.
  assert.equal(execute(process.execPath, ['-e', 'console.log("ok")']), 'ok');
  assert.equal(execute(process.execPath, ['-e', ''], { stdio: 'inherit' }), '');
  assert.throws(() => execute(process.execPath, ['-e', 'console.error("boom"); process.exit(2)']), /failed \(2\): boom/);
  assert.throws(() => execute(process.execPath, ['-e', 'process.kill(process.pid, "SIGTERM")']), /failed \(unknown\)/);
  assert.throws(() => execute('/nonexistent-binary-bloxwap-test', []), /ENOENT/);
  // verifyDiskImage with default options fails immediately on nonexistent image.
  await assert.rejects(verifyDiskImage('/nonexistent-bloxwap-image.dmg'));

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
  for (const file of ['BTC.svg', 'BloxwapSans-Variable.woff2', 'BloxwapMono-Variable.woff2']) {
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
  const fakeRun = (command, args) => {
    if (command === 'xcrun' && args[0] === '--show-sdk-path') return '/SDK/MacOSX.sdk';
    if (command === 'xcrun' && args[0] === 'swiftc') {
      const out = args[args.indexOf('-o') + 1];
      spawnSync(process.execPath, ['-e', `require('fs').writeFileSync(${JSON.stringify(out)}, 'mach-o')`]);
      return '';
    }
    if (command === 'plutil') return JSON.stringify(bundleMetadata(plan));
    if (command === 'xcrun' && args[0] === 'lipo') return 'arm64';
    if (command === 'xcrun' && args[0] === 'otool') return 'MH_MAGIC_64 ARM64 BUNDLE';
    return '';
  };

  // Full archive build (dir: false) invoking packageArtifacts & sign callback.
  const built = await buildMacOS(
    { projectRoot, asset: 'BTC', arch: 'arm64', channel: 'preview' },
    {
      host: 'darwin',
      run: fakeRun,
      verifyDisk: async () => 'ok',
      sign: async ({ packageArtifacts }) => ({ files: await packageArtifacts(), signed: false, notarized: false }),
    },
  );
  assert.equal(built.kind, 'screensaver');
  assert.equal(built.files.length, 2);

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

  // main() with injected runner, default buildDesktop runner (--dry-run), and CLI invocation paths.
  const received = [];
  await macosMain(['--asset', 'SOL'], async (argv) => { received.push(argv); });
  await macosMain(['--platform', 'macos', '--asset', 'ETH'], async (argv) => { received.push(argv); });
  assert.deepEqual(received, [['--asset', 'SOL', '--platform', 'macos'], ['--platform', 'macos', '--asset', 'ETH']]);
  await macosMain(['--asset', 'BTC', '--arch', 'arm64', '--dry-run']);
  await assert.rejects(macosMain(['--platform', 'windows']), /only builds native Mac screen savers/);

  const cliFail = spawnSync(process.execPath, [path.resolve('scripts/macos-build.mjs'), '--platform', 'windows'], { encoding: 'utf8', env: cliEnv });
  assert.equal(cliFail.status, 1);
  const cliDry = spawnSync(process.execPath, [path.resolve('scripts/macos-build.mjs'), '--asset', 'BTC', '--arch', 'arm64', '--dry-run'], { encoding: 'utf8', env: cliEnv });
  assert.equal(cliDry.status, 0);
  assert.match(cliDry.stdout, /"kind": "screensaver"/);
});
