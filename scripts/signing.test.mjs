import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { main as preflightMain, signingEnvironment, signingPlatform, signingPreflight, parseSigningArgs, stripSigningSecrets } from './signing-preflight.mjs';
import { assertAuthenticodeSignature, assertDeveloperIdSignature, execute as verifyExecute, main as verifySigningMain, sha256File, verifySigning } from './verify-signing.mjs';
import { macOSBuildPlan, bundleMetadata } from './macos-build.mjs';
import { signMacOSBundle, securityArgument, assertAcceptedNotarization, developerIdentity, execute as signExecute } from './sign-macos-bundle.mjs';

const macPlan = macOSBuildPlan({ asset: 'BTC', arch: 'arm64' });
const VERSION = macPlan.version;

const macCredentials = { CSC_LINK: 'certificate-secret', CSC_KEY_PASSWORD: 'password-secret', APPLE_ID: 'account-secret', APPLE_APP_SPECIFIC_PASSWORD: 'notary-secret', APPLE_TEAM_ID: 'ABCDEFGHIJ' };
const developerId = 'Authority=Developer ID Application: Bloxwap\nTeamIdentifier=ABCDEFGHIJ\nCodeDirectory v=20500 size=100 flags=0x10000(runtime)';

test('preview and Linux preflight work without signing credentials', () => {
  for (const platform of ['macos', 'windows', 'linux']) assert.equal(signingPreflight({ platform, channel: 'preview', env: {} }).signingRequired, false);
  assert.equal(signingPreflight({ platform: 'linux', channel: 'stable', env: {} }).signingRequired, false);
  assert.throws(() => signingPreflight({ platform: 'macos', channel: 'production', env: {} }), /preview or stable/);
});

test('stable Mac preflight rejects incomplete credential sets without revealing their values', () => {
  assert.equal(signingPreflight({ platform: 'darwin', channel: 'stable', env: macCredentials }).signingRequired, true);
  assert.throws(() => signingPreflight({ platform: 'macos', channel: 'stable', env: { ...macCredentials, APPLE_TEAM_ID: '' } }), /Missing APPLE_TEAM_ID/);
  assert.throws(() => signingPreflight({ platform: 'macos', channel: 'stable', env: { ...macCredentials, CSC_LINK: '' } }), (error) => !error.message.includes('password-secret') && error.message.includes('CSC_LINK'));
  assert.equal(signingPreflight({ platform: 'macos', channel: 'stable', env: { ...macCredentials, CSC_IDENTITY_AUTO_DISCOVERY: 'false' } }).signingRequired, true);
});

test('Mac notarization precedence matches the installed builder', () => {
  const env = { CSC_LINK: 'cert', CSC_KEY_PASSWORD: 'pass', APPLE_API_KEY: '/temporary/key.p8', APPLE_API_KEY_ID: 'KEY', APPLE_API_ISSUER: 'ISSUER' };
  assert.equal(signingPreflight({ platform: 'macos', channel: 'stable', env }).signingRequired, true);
  assert.throws(() => signingPreflight({ platform: 'macos', channel: 'stable', env: { ...env, APPLE_ID: 'partial-account' } }), /Missing APPLE_APP_SPECIFIC_PASSWORD/);
  assert.equal(signingPreflight({ platform: 'macos', channel: 'stable', env: { CSC_LINK: 'cert', CSC_KEY_PASSWORD: 'pass', APPLE_KEYCHAIN_PROFILE: 'notary' } }).signingRequired, true);
});

test('stable Windows requires a certificate and its password', () => {
  assert.throws(() => signingPreflight({ platform: 'windows', channel: 'stable', env: {} }), /WIN_CSC_LINK/);
  assert.throws(() => signingPreflight({ platform: 'windows', channel: 'stable', env: { WIN_CSC_LINK: 'secret' } }), /WIN_CSC_KEY_PASSWORD/);
  assert.equal(signingPreflight({ platform: 'windows', channel: 'stable', env: { WIN_CSC_LINK: 'cert', WIN_CSC_KEY_PASSWORD: 'pass' } }).signingRequired, true);
});

test('preview environment removes signing material without mutating its source', () => {
  const placeholder = 'fixture';
  const signingFixtures = Object.fromEntries(
    ['WIN_CSC_LINK', 'WIN_CSC_KEY_PASSWORD', 'APPLE_API_KEY', 'AZURE_CLIENT_SECRET'].map((name) => [name, placeholder]),
  );
  const input = { ...macCredentials, ...signingFixtures, PATH: '/bin', GITHUB_TOKEN: placeholder, SCREENSAVER_ASSET: 'SOL' };
  const stripped = stripSigningSecrets(input);
  assert.deepEqual(stripped, { PATH: '/bin', GITHUB_TOKEN: placeholder, SCREENSAVER_ASSET: 'SOL' });
  const env = signingEnvironment({ channel: 'preview', env: input });
  assert.deepEqual(env, { PATH: '/bin', GITHUB_TOKEN: placeholder, SCREENSAVER_ASSET: 'SOL', SCREENSAVER_RELEASE_CHANNEL: 'preview', CSC_IDENTITY_AUTO_DISCOVERY: 'false' });
  assert.equal(input.CSC_LINK, 'certificate-secret');
  assert.equal(signingEnvironment({ channel: 'stable', env: input }).CSC_LINK, 'certificate-secret');
});

test('signature validation rejects ad-hoc, non-hardened, invalid, and untimestamped signatures', () => {
  assert.doesNotThrow(() => assertDeveloperIdSignature(developerId));
  assert.throws(() => assertDeveloperIdSignature('Signature=adhoc\nTeamIdentifier=not set'), /Developer ID/);
  assert.throws(() => assertDeveloperIdSignature(developerId.replace('(runtime)', '')), /hardened runtime/);
  assert.doesNotThrow(() => assertAuthenticodeSignature({ status: 'Valid', hasSigner: true, hasTimestamp: true }));
  assert.throws(() => assertAuthenticodeSignature({ status: 'UnknownError', hasSigner: true, hasTimestamp: true }), /not valid/);
  assert.throws(() => assertAuthenticodeSignature({ status: 'Valid', hasSigner: true, hasTimestamp: false }), /timestamp/);
});

async function fixture(t, platform, extensions, arch = platform === 'macos' ? 'arm64' : 'x64') {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'bloxwap-signing-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const format of extensions) await writeFile(path.join(directory, `bloxwap-screensaver-bitcoin-${VERSION}-${platform}-${arch}.${format}`), `${platform} ${format} fixture`);
  return directory;
}

test('Linux preview evidence binds hashes to all expected application files without signing claims', async (t) => {
  const directory = await fixture(t, 'linux', ['AppImage', 'deb']);
  const report = await verifySigning({ platform: 'linux', channel: 'preview', directory, run: () => { throw new Error('must not invoke signing tools'); } });
  assert.equal(report.files.length, 2);
  for (const file of report.files) {
    assert.equal(file.signed, false);
    assert.equal(file.kind, 'application');
    assert.equal(file.sha256, await sha256File(path.join(directory, file.filename)));
  }
  assert.deepEqual(JSON.parse(await readFile(path.join(directory, 'signing.json'), 'utf8')), report);
});

test('missing/mixed installers and failed reruns cannot leave successful signing evidence', async (t) => {
  const directory = await fixture(t, 'linux', ['AppImage', 'deb']);
  await verifySigning({ platform: 'linux', channel: 'preview', directory });
  await rm(path.join(directory, `bloxwap-screensaver-bitcoin-${VERSION}-linux-x64.deb`));
  await assert.rejects(verifySigning({ platform: 'linux', channel: 'preview', directory }), /Expected exactly one/);
  await assert.rejects(readFile(path.join(directory, 'signing.json')), { code: 'ENOENT' });
  await writeFile(path.join(directory, `bloxwap-screensaver-solana-${VERSION}-linux-x64.deb`), 'wrong edition');
  await assert.rejects(verifySigning({ platform: 'linux', channel: 'preview', directory }), /mixes asset editions/);
});

function macRunner(calls, { channel = 'stable', wrongAsset = false, wrongArchitecture = false, application = false } = {}) {
  return (command, args) => {
    calls.push([command, ...args]);
    const destination = command === 'ditto' ? args[3] : command === 'hdiutil' && args[0] === 'attach' ? args[4] : null;
    if (destination) {
      const bundle = path.join(destination, application ? 'Legacy.app' : path.basename(macPlan.bundle));
      mkdirSync(bundle);
      if (!application) {
        const contents = {
          'Contents/Info.plist': 'fixture metadata',
          [`Contents/MacOS/${macPlan.identity}`]: 'fixture Mach-O bundle',
          'Contents/Resources/edition.json': JSON.stringify({ symbol: 'BTC', name: 'Bitcoin', slug: 'bitcoin' }),
          'Contents/Resources/dist/index.html': '<script src="./assets/index.js"></script>',
          'Contents/Resources/dist/assets/index.js': '/* renderer */',
          'Contents/Resources/dist/third-party-notices.txt': 'notices',
          'Contents/Resources/dist/brand/BTC.svg': '<svg/>',
          'Contents/Resources/dist/brand/BloxwapSans-Variable.latin.woff2': 'font',
          'Contents/Resources/dist/brand/BloxwapSans-Variable.other.woff2': 'font',
          'Contents/Resources/dist/brand/BloxwapMono-Variable.latin.woff2': 'font',
        };
        for (const [name, content] of Object.entries(contents)) { mkdirSync(path.dirname(path.join(bundle, name)), { recursive: true }); writeFileSync(path.join(bundle, name), content); }
      }
    }
    if (command === 'plutil') return { stdout: JSON.stringify({ ...bundleMetadata(macPlan), ...(wrongAsset ? { BloxwapAssetSymbol: 'ETH' } : {}) }), stderr: '' };
    if (command === 'xcrun' && args[0] === 'lipo') return { stdout: wrongArchitecture ? 'x86_64' : 'arm64', stderr: '' };
    if (command === 'xcrun' && args[0] === 'otool') return { stdout: 'Mach header\nMH_MAGIC_64 ARM64 BUNDLE', stderr: '' };
    return { stdout: '', stderr: command === 'codesign' && args[0] === '--display' ? channel === 'stable' ? developerId : 'Signature=adhoc' : '' };
  };
}

test('stable Mac verifies the native saver from each download and always detaches DMGs', async (t) => {
  const directory = await fixture(t, 'macos', ['dmg', 'zip']);
  const calls = [];
  const run = macRunner(calls);
  const report = await verifySigning({ platform: 'macos', channel: 'stable', directory, host: 'darwin', run });
  assert.ok(report.files.every((file) => file.signed && file.notarized && file.kind === 'screensaver' && file.verification === 'embedded-screensaver'));
  assert.equal(calls.filter(([command]) => command === 'spctl').length, 1);
  assert.equal(calls.filter(([command, subcommand]) => command === 'xcrun' && subcommand === 'stapler').length, 1);
  assert.equal(calls.filter(([command, ...args]) => command === 'codesign' && args.includes('--check-notarization')).length, 2);
  assert.equal(calls.filter(([command, action]) => command === 'hdiutil' && action === 'detach').length, 1);
  await assert.rejects(verifySigning({ platform: 'macos', channel: 'stable', directory, host: 'darwin', run: (command, args) => {
    const result = run(command, args);
    if (command === 'xcrun' && args[0] === 'stapler') throw new Error('Missing stapled ticket');
    return result;
  } }), /Missing stapled ticket/);
  assert.equal(calls.filter(([command, action]) => command === 'hdiutil' && action === 'detach').length, 2);
  await assert.rejects(readFile(path.join(directory, 'signing.json')), { code: 'ENOENT' });
});

test('preview Mac archive verification rejects apps, wrong assets, and wrong architectures', async (t) => {
  const directory = await fixture(t, 'macos', ['dmg', 'zip']);
  const report = await verifySigning({ platform: 'macos', channel: 'preview', directory, host: 'darwin', run: macRunner([], { channel: 'preview' }) });
  assert.ok(report.files.every((file) => file.kind === 'screensaver' && !file.signed && !file.notarized));
  await assert.rejects(verifySigning({ platform: 'macos', channel: 'preview', directory, host: 'darwin', run: macRunner([], { channel: 'preview', application: true }) }), /native .saver/);
  await assert.rejects(verifySigning({ platform: 'macos', channel: 'preview', directory, host: 'darwin', run: macRunner([], { channel: 'preview', wrongAsset: true }) }), /BloxwapAssetSymbol/);
  await assert.rejects(verifySigning({ platform: 'macos', channel: 'preview', directory, host: 'darwin', run: macRunner([], { channel: 'preview', wrongArchitecture: true }) }), /architecture/);
});

test('native preview signing is ad-hoc, uses no Electron entitlements, and signs before archiving', async () => {
  const calls = [];
  let packaged = false;
  const report = await signMacOSBundle({ bundle: '/tmp/Bloxwap Bitcoin.saver', channel: 'preview', host: 'darwin', env: {}, run: (command, args) => { assert.equal(packaged, false); calls.push([command, ...args]); return { stdout: '', stderr: '' }; }, packageArtifacts: async () => { packaged = true; return ['/tmp/bitcoin.dmg', '/tmp/bitcoin.zip']; } });
  assert.equal(report.signed, false);
  assert.equal(report.kind, 'screensaver');
  assert.ok(calls[0].includes('-'));
  assert.ok(!calls.flat().includes('--entitlements'));
  assert.ok(!calls.flat().includes('--options'));
});

test('native stable signing keeps credential material out of argv and cleans the ephemeral keychain on rejection', async () => {
  const calls = [];
  const env = { ...macCredentials, CSC_LINK: Buffer.from('fixture certificate').toString('base64') };
  const run = (command, args, options = {}) => {
    calls.push({ command, args, options });
    assert.ok(!args.some((arg) => [env.CSC_LINK, env.CSC_KEY_PASSWORD, env.APPLE_ID, env.APPLE_APP_SPECIFIC_PASSWORD].includes(arg)));
    if (command.endsWith('/security') && args[0] === 'list-keychains' && !args.includes('-s')) return { stdout: '    "/Users/example/Library/Keychains/login.keychain-db"\n', stderr: '' };
    if (args[0] === 'find-identity') return { stdout: `  1) ${'A'.repeat(40)} "Developer ID Application: Bloxwap (ABCDEFGHIJ)"\n`, stderr: '' };
    if (args[0] === 'notarytool' && args[1] === 'submit') return { stdout: '{"status":"Invalid","id":"fixture"}', stderr: '' };
    return { stdout: '', stderr: '' };
  };
  await assert.rejects(signMacOSBundle({ bundle: '/tmp/Bloxwap Bitcoin.saver', channel: 'stable', env, host: 'darwin', run, packageArtifacts: async () => ['/tmp/bitcoin.dmg', '/tmp/bitcoin.zip'] }), /not accepted/);
  assert.ok(calls.some((call) => call.args[0] === '-i' && call.options.input.includes('import') && call.options.sensitive));
  assert.ok(calls.some((call) => call.args[0] === 'notarytool' && call.args[1] === 'store-credentials' && call.options.input === '\naccount-secret\nnotary-secret\nABCDEFGHIJ\n'));
  assert.ok(calls.some((call) => call.args[0] === 'delete-keychain'));
  assert.ok(calls.some((call) => call.args[0] === 'list-keychains' && call.args.includes('-s') && call.args.includes('/Users/example/Library/Keychains/login.keychain-db')));
  assert.throws(() => securityArgument('password\ncommand'), /single-line/);
  assert.throws(() => assertAcceptedNotarization('{"status":"In Progress","id":"fixture"}'), /not accepted/);
});

test('stable Windows verifies both the installer and unpacked app with a path-safe PowerShell call', async (t) => {
  const directory = await fixture(t, 'windows', ['exe']);
  await mkdir(path.join(directory, 'win-unpacked'));
  await writeFile(path.join(directory, 'win-unpacked', "Bloxwap Bitcoin's.exe"), 'application');
  const calls = [];
  const report = await verifySigning({ platform: 'windows', channel: 'stable', directory, host: 'win32', run: (command, args, options) => {
    calls.push({ command, args, file: options.env.SCREENSAVER_VERIFY_FILE });
    assert.ok(!args.join(' ').includes('Bitcoin'));
    return { stdout: JSON.stringify({ status: 'Valid', hasSigner: true, hasTimestamp: true }), stderr: '' };
  } });
  assert.equal(calls.length, 2);
  assert.ok(calls.every((call) => call.command === 'powershell.exe'));
  assert.equal(report.files[0].timestamped, true);
  await assert.rejects(verifySigning({ platform: 'windows', channel: 'stable', directory, host: 'win32', run: () => ({ stdout: '{"status":"Valid","hasSigner":true,"hasTimestamp":false}', stderr: '' }) }), /timestamp/);
});

test('stable verification refuses the wrong OS and the CLI rejects ambiguous flags', async (t) => {
  const directory = await fixture(t, 'windows', ['exe']);
  await assert.rejects(verifySigning({ platform: 'windows', channel: 'stable', directory, host: 'darwin' }), /native windows runner/);
  assert.throws(() => parseSigningArgs(['--platform', 'windows', '--platform', 'linux']), /Duplicate/);
  assert.throws(() => parseSigningArgs(['--platform']), /Invalid/);
  assert.deepEqual(parseSigningArgs(['--platform', 'linux', '--channel', 'preview']), { platform: 'linux', channel: 'preview' });
});

test('signing-preflight covers invalid platforms, missing notarization credentials, defaults, and main output', (t) => {
  const prevChannel = process.env.SCREENSAVER_RELEASE_CHANNEL;
  delete process.env.SCREENSAVER_RELEASE_CHANNEL;
  t.after(() => {
    if (prevChannel === undefined) delete process.env.SCREENSAVER_RELEASE_CHANNEL;
    else process.env.SCREENSAVER_RELEASE_CHANNEL = prevChannel;
  });
  assert.throws(() => signingPlatform('solaris'), /must be macos, windows, or linux/);
  assert.equal(signingPreflight().channel, 'preview');
  assert.equal(signingEnvironment().SCREENSAVER_RELEASE_CHANNEL, 'preview');
  assert.throws(() => signingEnvironment({ channel: 'beta' }), /preview or stable/);
  assert.throws(
    () => signingPreflight({ platform: 'macos', channel: 'stable', env: { CSC_LINK: 'cert', CSC_KEY_PASSWORD: 'pass' } }),
    /Notarization requires APPLE_ID/,
  );

  // main() in-process output and error checks (without spawning child Node processes).
  const logs = [];
  t.mock.method(console, 'log', (line) => { logs.push(String(line)); });
  assert.equal(preflightMain(['--platform', 'linux', '--channel', 'preview']).signingRequired, false);
  assert.match(logs.at(-1), /no publisher-signing claim/);
  const prevWinLink = process.env.WIN_CSC_LINK;
  const prevWinPass = process.env.WIN_CSC_KEY_PASSWORD;
  process.env.WIN_CSC_LINK = 'cert';
  process.env.WIN_CSC_KEY_PASSWORD = 'pass';
  try {
    assert.equal(preflightMain(['--platform', 'windows', '--channel', 'stable']).signingRequired, true);
    assert.match(logs.at(-1), /signing credentials configured/);
  } finally {
    if (prevWinLink === undefined) delete process.env.WIN_CSC_LINK; else process.env.WIN_CSC_LINK = prevWinLink;
    if (prevWinPass === undefined) delete process.env.WIN_CSC_KEY_PASSWORD; else process.env.WIN_CSC_KEY_PASSWORD = prevWinPass;
  }
  assert.throws(() => preflightMain(['--platform', 'solaris']), /Signing platform/);
});

test('sign-macos-bundle covers execute, certificate sources, notary auth modes, accepted notarization, and keychain cleanup errors', async (t) => {
  assert.throws(() => signExecute('/nonexistent-bloxwap-signer', []), /ENOENT/);

  assert.throws(() => developerIdentity('0 valid identities found'), /exactly one valid Developer ID/);
  assert.throws(() => assertAcceptedNotarization('not-json'), /did not return a JSON result/);
  assert.equal(assertAcceptedNotarization('{"status":"Accepted","id":"sub-1"}'), 'sub-1');
  assert.throws(() => assertAcceptedNotarization('{"status":"Accepted","id":123}'), /not accepted/);

  // Validation guards on host, bundle, and packageArtifacts return shape.
  await assert.rejects(signMacOSBundle(), process.platform === 'darwin' ? /requires a native \.saver bundle/ : /requires macOS/);
  await assert.rejects(signMacOSBundle({ host: 'darwin' }), /requires a native \.saver bundle/);
  await assert.rejects(signMacOSBundle({ bundle: '/tmp/a.saver', host: 'linux' }), /requires macOS/);
  await assert.rejects(signMacOSBundle({ bundle: '/tmp/a.app', host: 'darwin' }), /requires a native \.saver bundle/);
  await assert.rejects(signMacOSBundle({
    bundle: '/tmp/a.saver', channel: 'preview', host: 'darwin', env: {},
    run: () => ({ stdout: '', stderr: '' }),
    packageArtifacts: async () => ['/tmp/only.dmg'],
  }), /exactly one DMG and one ZIP/);

  // Preview without packageArtifacts returns empty files array.
  const previewNoPkg = await signMacOSBundle({
    bundle: '/tmp/a.saver', channel: 'preview', host: 'darwin', env: {},
    run: () => ({ stdout: '', stderr: '' }),
  });
  assert.deepEqual(previewNoPkg.files, []);

  // Helper runner for accepted stable signing & notarization.
  const okRun = (calls) => (command, args, options = {}) => {
    calls.push({ command, args, options });
    if (command.endsWith('/security') && args[0] === 'list-keychains' && !args.includes('-s')) {
      return { stdout: '    "/Users/example/Library/Keychains/login.keychain-db"\n', stderr: '' };
    }
    if (args[0] === 'find-identity') return { stdout: `  1) ${'A'.repeat(40)} "Developer ID Application: Bloxwap (ABCDEFGHIJ)"\n`, stderr: '' };
    if (args[0] === 'notarytool' && args[1] === 'submit') return { stdout: '{"status":"Accepted","id":"ok-id"}', stderr: '' };
    return { stdout: '', stderr: '' };
  };

  // Full stable success with DMG + ZIP, HTTPS certificate download, and APPLE_KEYCHAIN_PROFILE (+ APPLE_KEYCHAIN).
  const prevFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = prevFetch; });
  globalThis.fetch = async (url) => ({ ok: true, url: String(url), arrayBuffer: async () => new TextEncoder().encode('cert-bytes').buffer });
  const calls1 = [];
  const full = await signMacOSBundle({
    bundle: '/tmp/Bloxwap Bitcoin.saver', channel: 'stable', host: 'darwin',
    env: { CSC_LINK: 'https://example.com/cert.p12', CSC_KEY_PASSWORD: 'pass', APPLE_KEYCHAIN_PROFILE: 'prof', APPLE_KEYCHAIN: '/tmp/custom.keychain' },
    run: okRun(calls1),
    packageArtifacts: async () => ['/tmp/bitcoin.dmg', '/tmp/bitcoin.zip'],
  });
  assert.equal(full.signed, true);
  assert.equal(full.notarized, true);
  assert.equal(full.submissions.length, 2);
  assert.ok(calls1.some((c) => c.args[0] === 'stapler' && c.args[1] === 'staple'));

  // HTTPS non-ok / downgraded URL rejection.
  globalThis.fetch = async () => ({ ok: false, url: 'http://insecure/cert.p12', arrayBuffer: async () => new ArrayBuffer(0) });
  await assert.rejects(signMacOSBundle({
    bundle: '/tmp/Bloxwap Bitcoin.saver', channel: 'stable', host: 'darwin',
    env: { CSC_LINK: 'https://example.com/cert.p12', CSC_KEY_PASSWORD: 'pass', APPLE_KEYCHAIN_PROFILE: 'prof' },
    run: okRun([]),
  }), /Could not download/);

  // Certificate from file: URL, filesystem path, empty file, invalid base64, API key auth, and no packageArtifacts (ditto fallback).
  const certDir = await mkdtemp(path.join(os.tmpdir(), 'bloxwap-cert-'));
  t.after(() => rm(certDir, { recursive: true, force: true }));
  const certFile = path.join(certDir, 'cert.p12');
  const emptyFile = path.join(certDir, 'empty.p12');
  await writeFile(certFile, 'pkcs12-data');
  await writeFile(emptyFile, '');

  const callsApi = [];
  const noArchives = await signMacOSBundle({
    bundle: '/tmp/Bloxwap Bitcoin.saver', channel: 'stable', host: 'darwin',
    env: { CSC_LINK: pathToFileURL(certFile).href, CSC_KEY_PASSWORD: 'pass', APPLE_API_KEY: '/tmp/key.p8', APPLE_API_KEY_ID: 'KID', APPLE_API_ISSUER: 'ISS' },
    run: okRun(callsApi),
  });
  assert.deepEqual(noArchives.files, []);
  assert.ok(callsApi.some((c) => c.command.endsWith('/ditto')));

  // Absolute path cert + APPLE_KEYCHAIN_PROFILE without APPLE_KEYCHAIN.
  const callsPath = [];
  await signMacOSBundle({
    bundle: '/tmp/Bloxwap Bitcoin.saver', channel: 'stable', host: 'darwin',
    env: { CSC_LINK: certFile, CSC_KEY_PASSWORD: 'pass', APPLE_KEYCHAIN_PROFILE: 'prof' },
    run: okRun(callsPath),
  });
  assert.ok(callsPath.some((c) => c.args.includes('--keychain-profile') && !c.args.includes('/tmp/custom.keychain')));

  // ~/ path cert (fails ENOENT before keychain creation, still exercises ~/ expansion branch).
  await assert.rejects(signMacOSBundle({
    bundle: '/tmp/Bloxwap Bitcoin.saver', channel: 'stable', host: 'darwin',
    env: { CSC_LINK: '~/nonexistent-bloxwap-cert-xyz.p12', CSC_KEY_PASSWORD: 'pass', APPLE_KEYCHAIN_PROFILE: 'prof' },
    run: okRun([]),
  }));

  // Empty certificate file and invalid base64.
  await assert.rejects(signMacOSBundle({
    bundle: '/tmp/Bloxwap Bitcoin.saver', channel: 'stable', host: 'darwin',
    env: { CSC_LINK: emptyFile, CSC_KEY_PASSWORD: 'pass', APPLE_KEYCHAIN_PROFILE: 'prof' },
    run: okRun([]),
  }), /empty or exceeds/);
  await assert.rejects(signMacOSBundle({
    bundle: '/tmp/Bloxwap Bitcoin.saver', channel: 'stable', host: 'darwin',
    env: { CSC_LINK: 'not!valid!base64', CSC_KEY_PASSWORD: 'pass', APPLE_KEYCHAIN_PROFILE: 'prof' },
    run: okRun([]),
  }), /must be a certificate path/);

  // Keychain cleanup errors during finally.
  await assert.rejects(signMacOSBundle({
    bundle: '/tmp/Bloxwap Bitcoin.saver', channel: 'stable', host: 'darwin',
    env: { CSC_LINK: certFile, CSC_KEY_PASSWORD: 'pass', APPLE_KEYCHAIN_PROFILE: 'prof' },
    run: (command, args) => {
      if (args[0] === 'delete-keychain' || (args[0] === 'list-keychains' && args.includes('-s'))) throw new Error('cleanup boom');
      return okRun([])(command, args);
    },
  }), /Could not restore the temporary signing keychain state/);
});

test('verify-signing covers execute, edge validations, and main execution', async (t) => {
  assert.throws(() => verifyExecute('/nonexistent-bloxwap-verifier', []), /ENOENT/);

  // Missing directory / invalid channel.
  await assert.rejects(verifySigning(), /--directory must identify/);
  await assert.rejects(verifySigning({ platform: 'linux', channel: 'beta', directory: '/tmp' }), /preview or stable/);

  // Extra subdir + unrelated file ignored; unexpected installer name; arm64 windows rejected; empty installer rejected.
  const dir = await fixture(t, 'windows', ['exe']);
  await mkdir(path.join(dir, 'notes-dir'));
  await writeFile(path.join(dir, 'README.txt'), 'ignored');
  const previewWin = await verifySigning({ platform: 'windows', channel: 'preview', directory: dir });
  assert.equal(previewWin.files.length, 1);

  await writeFile(path.join(dir, 'unexpected.exe'), 'bad');
  await assert.rejects(verifySigning({ platform: 'windows', channel: 'preview', directory: dir }), /Unexpected installer filename/);
  await rm(path.join(dir, 'unexpected.exe'));

  await writeFile(path.join(dir, `bloxwap-screensaver-bitcoin-${VERSION}-windows-arm64.exe`), 'arm');
  await assert.rejects(verifySigning({ platform: 'windows', channel: 'preview', directory: dir }), /support x64 only/);
  await rm(path.join(dir, `bloxwap-screensaver-bitcoin-${VERSION}-windows-arm64.exe`));

  const exePath = path.join(dir, `bloxwap-screensaver-bitcoin-${VERSION}-windows-x64.exe`);
  const exeBackup = await readFile(exePath);
  await writeFile(exePath, '');
  await assert.rejects(verifySigning({ platform: 'windows', channel: 'preview', directory: dir }), /Installer is empty/);
  await writeFile(exePath, exeBackup);

  // Stable Windows: empty win-unpacked, invalid JSON from PowerShell, file mutated mid-verification.
  await mkdir(path.join(dir, 'win-unpacked'));
  await assert.rejects(verifySigning({ platform: 'windows', channel: 'stable', directory: dir, host: 'win32', run: () => ({ stdout: '{}', stderr: '' }) }), /requires the unpacked application executable/);
  await writeFile(path.join(dir, 'win-unpacked/app.exe'), 'exe');
  await assert.rejects(verifySigning({ platform: 'windows', channel: 'stable', directory: dir, host: 'win32', run: () => ({ stdout: 'not-json', stderr: '' }) }), /did not return valid JSON/);
  await assert.rejects(verifySigning({
    platform: 'windows', channel: 'stable', directory: dir, host: 'win32',
    run: (_cmd, _args, opts) => {
      if (opts.env.SCREENSAVER_VERIFY_FILE === exePath) writeFileSync(exePath, 'mutated');
      return { stdout: JSON.stringify({ status: 'Valid', hasSigner: true, hasTimestamp: true }), stderr: '' };
    },
  }), /Installer changed during verification/);
  await writeFile(exePath, exeBackup);

  // Mac preview missing ad-hoc signature and mismatched bundle name.
  const macDir = await fixture(t, 'macos', ['dmg', 'zip']);
  await assert.rejects(verifySigning({
    platform: 'macos', channel: 'preview', directory: macDir, host: 'darwin',
    run: (command, args) => {
      const result = macRunner([], { channel: 'preview' })(command, args);
      if (command === 'codesign' && args[0] === '--display') return { stdout: '', stderr: 'Signature=none' };
      return result;
    },
  }), /must have an ad-hoc signature/);

  await assert.rejects(verifySigning({
    platform: 'macos', channel: 'preview', directory: macDir, host: 'darwin',
    run: (command, args) => {
      const destination = command === 'ditto' ? args[3] : command === 'hdiutil' && args[0] === 'attach' ? args[4] : null;
      if (destination) mkdirSync(path.join(destination, 'Wrong Name.saver'));
      return { stdout: '', stderr: '' };
    },
  }), /version\/name does not match/);

  // verifySigningMain in-process (stable, preview, and invalid platform).
  const logs = [];
  t.mock.method(console, 'log', (line) => { logs.push(String(line)); });
  await verifySigningMain(
    ['--platform', 'windows', '--channel', 'stable', '--directory', dir],
    { host: 'win32', run: () => ({ stdout: JSON.stringify({ status: 'Valid', hasSigner: true, hasTimestamp: true }), stderr: '' }) },
  );
  assert.match(logs.at(-1), /with platform signature verification/);
  const linuxDir = await fixture(t, 'linux', ['AppImage', 'deb']);
  await verifySigningMain(['--platform', 'linux', '--channel', 'preview', '--directory', linuxDir]);
  assert.match(logs.at(-1), /no publisher-signing claim/);
  await assert.rejects(verifySigningMain(['--platform', 'bad']), /Signing platform/);
});

test('signing validators block Object.prototype keys, quadratic ReDoS, and null notarization payloads', async (t) => {
  for (const key of ['toString', '__proto__', 'constructor', 'valueOf']) {
    assert.throws(() => signingPlatform(key), /Signing platform must be macos, windows, or linux/);
    assert.throws(() => signingPreflight({ platform: key, channel: 'preview', env: {} }), /Signing platform must be macos, windows, or linux/);
  }

  // Invalid prototype-key platform must reject before touching an existing signing.json.
  const dir = await fixture(t, 'linux', ['AppImage', 'deb']);
  await verifySigning({ platform: 'linux', channel: 'preview', directory: dir });
  await assert.rejects(verifySigning({ platform: 'toString', channel: 'preview', directory: dir }), /Signing platform must be macos, windows, or linux/);
  assert.ok(await readFile(path.join(dir, 'signing.json'), 'utf8'));

  // assertDeveloperIdSignature must run in linear time on adversarial repeated flags= lines.
  const adversarial = `Authority=Developer ID Application: Example\nTeamIdentifier=ABCDE12345\nCodeDirectory ${'flags='.repeat(5_000)}nope`;
  const started = performance.now();
  assert.throws(() => assertDeveloperIdSignature(adversarial), /hardened runtime/);
  assert.ok(performance.now() - started < 1_000, 'assertDeveloperIdSignature should complete in linear time');
  assert.throws(() => assertDeveloperIdSignature(null), /Developer ID/);
  assert.doesNotThrow(() => assertDeveloperIdSignature('Authority=Developer ID Application: Example\nTeamIdentifier=ABCDE12345\nCodeDirectory v=20500 flags=runtime'));

  // assertAcceptedNotarization must reject JSON primitives/null cleanly without TypeError.
  for (const raw of ['null', '[]', '123', '"Accepted"']) {
    assert.throws(() => assertAcceptedNotarization(raw), (err) => !(err instanceof TypeError) && /not accepted/.test(err.message));
  }
  for (const bad of [null, undefined, 123, {}]) {
    assert.throws(() => developerIdentity(bad), (err) => !(err instanceof TypeError) && /Developer ID Application/.test(err.message));
  }
  for (const badArgs of [null, undefined, [null], ['--platform', null]]) {
    assert.throws(() => parseSigningArgs(badArgs), (err) => !(err instanceof TypeError) && /Invalid signing arguments/.test(err.message));
  }
});
