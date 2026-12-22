import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { conflictingAsset, parseSmokeArgs, parseUninstallCommand, resolveArtifactPlans, runDesktopSmoke, sha256File } from './desktop-smoke.mjs';

const PACKAGE_VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

test('parseSmokeArgs validates platforms, unique assets, and timeout bounds', () => {
  const parsed = parseSmokeArgs(['--platform', 'linux', '--assets', 'btc,sol', '--require-live', '--timeout-ms', '60000']);
  assert.deepEqual(parsed, {
    platform: 'linux',
    arch: 'x64',
    assets: ['BTC', 'SOL'],
    output: undefined,
    requireLive: true,
    timeoutMs: 60000,
  });

  assert.throws(() => parseSmokeArgs(['--platform', 'macos']), /supports windows and linux/);
  assert.throws(() => parseSmokeArgs(['--platform', 'windows', '--assets', 'BTC,BTC']), /unique asset symbols/);
  assert.throws(() => parseSmokeArgs(['--platform', 'windows', '--assets', '']), /unique asset symbols/);
  assert.throws(() => parseSmokeArgs(['--platform', 'windows', '--timeout-ms', '100']), /between 5000 and 180000/);
});

test('conflictingAsset picks a different catalog asset for immutability checks', () => {
  assert.equal(conflictingAsset('BTC'), 'HYPE');
  assert.equal(conflictingAsset('SOL'), 'HYPE');
  assert.equal(conflictingAsset('HYPE'), 'ETH');
});

test('parseUninstallCommand extracts quoted and unquoted NSIS executables with flags', () => {
  assert.deepEqual(
    parseUninstallCommand('"C:\\Users\\runner\\AppData\\Local\\Programs\\bloxwap-screensaver-bitcoin\\Uninstall Bloxwap Bitcoin Screensaver.exe" /currentuser'),
    {
      command: 'C:\\Users\\runner\\AppData\\Local\\Programs\\bloxwap-screensaver-bitcoin\\Uninstall Bloxwap Bitcoin Screensaver.exe',
      args: ['/currentuser'],
    },
  );
  assert.deepEqual(
    parseUninstallCommand('C:\\Program Files\\Bloxwap\\Uninstall.exe /S'),
    { command: 'C:\\Program Files\\Bloxwap\\Uninstall.exe', args: ['/S'] },
  );
  assert.throws(() => parseUninstallCommand(''), /Empty UninstallString/);
  assert.throws(() => parseUninstallCommand('"unterminated'), /Malformed quoted/);
});

test('resolveArtifactPlans maps Windows and Linux release artifact paths cleanly', () => {
  const winPlans = resolveArtifactPlans({ platform: 'windows', arch: 'x64', assets: ['BTC', 'SOL'] });
  assert.equal(winPlans.length, 2);
  assert.ok(winPlans[0].files.some((f) => f.endsWith(`bloxwap-screensaver-bitcoin-${PACKAGE_VERSION}-windows-x64.exe`)));
  assert.ok(winPlans[1].files.some((f) => f.endsWith(`bloxwap-screensaver-solana-${PACKAGE_VERSION}-windows-x64.exe`)));

  const linuxPlans = resolveArtifactPlans({ platform: 'linux', arch: 'x64', assets: ['BTC'] });
  assert.equal(linuxPlans[0].files.length, 2);
  assert.ok(linuxPlans[0].files.some((f) => f.endsWith('.deb')));
  assert.ok(linuxPlans[0].files.some((f) => f.endsWith('.AppImage')));
});

test('sha256File hashes file contents and runDesktopSmoke refuses wrong host OS', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'bloxwap-smoke-test-'));
  try {
    const file = path.join(dir, 'sample.txt');
    await writeFile(file, 'bloxwap');
    const digest = await sha256File(file);
    assert.match(digest, /^[a-f0-9]{64}$/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  const wrongPlatform = process.platform === 'linux' ? 'windows' : 'linux';
  await assert.rejects(() => runDesktopSmoke(['--platform', wrongPlatform]), /native .* host/);
});
