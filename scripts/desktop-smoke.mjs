import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { runMain } from './lib/cli.mjs';
import { artifactNames, desktopOptions, nativePlatform } from './lib/desktop-config.cjs';
import { stripSigningSecrets } from './signing-preflight.mjs';

const PROJECT_ROOT = fileURLToPath(new URL('../', import.meta.url));
const TEST_IDLE_MINUTES = [10, 15, 30];

export function parseSmokeArgs(args = []) {
  const { values } = parseArgs({
    args,
    options: {
      platform: { type: 'string' },
      arch: { type: 'string', default: 'x64' },
      assets: { type: 'string', default: 'BTC,SOL' },
      output: { type: 'string' },
      'require-live': { type: 'boolean', default: false },
      'timeout-ms': { type: 'string', default: '45000' },
    },
  });
  const platform = values.platform ?? nativePlatform();
  if (!['windows', 'linux'].includes(platform)) {
    throw new Error(`desktop-smoke.mjs supports windows and linux; got ${platform}. Use scripts/macos-smoke.mjs on macOS.`);
  }
  const assets = values.assets.split(',').map((item) => item.trim().toUpperCase()).filter(Boolean);
  if (assets.length === 0 || new Set(assets).size !== assets.length) {
    throw new Error('--assets must list one or more unique asset symbols (e.g. BTC or BTC,SOL).');
  }
  const timeoutMs = Number(values['timeout-ms']);
  if (!Number.isFinite(timeoutMs) || timeoutMs < 5000 || timeoutMs > 180000) {
    throw new Error('--timeout-ms must be between 5000 and 180000.');
  }
  return {
    platform,
    arch: values.arch,
    assets,
    output: values.output,
    requireLive: values['require-live'],
    timeoutMs,
  };
}

export function conflictingAsset(symbol) {
  return symbol === 'HYPE' ? 'ETH' : 'HYPE';
}

export async function sha256File(filePath) {
  const hash = createHash('sha256');
  hash.update(await readFile(filePath));
  return hash.digest('hex');
}

export function resolveArtifactPlans({ platform, arch, assets, projectRoot = PROJECT_ROOT }) {
  return assets.map((asset) => {
    const options = desktopOptions({ asset, platform, arch, projectRoot });
    const files = artifactNames(options).map((name) => path.join(options.outputDirectory, name));
    return { options, files };
  });
}

function runCommand(command, args, options = {}) {
  const env = stripSigningSecrets(options.env ?? process.env);
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, ...options, env });
  if (result.error || result.status !== 0) {
    const output = [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
    throw new Error(`${command} ${args.join(' ')} failed (${result.status ?? result.error?.code ?? 'unknown'}): ${output}`);
  }
  return String(result.stdout ?? '').trim();
}

async function exists(filePath) {
  return Boolean(await stat(filePath).catch(() => null));
}

async function waitFor(predicate, timeoutMs, intervalMs = 500, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await delay(intervalMs);
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
}

function queryWindowsUninstallEntry(displayName) {
  const script = `
$ErrorActionPreference = 'Stop'
$paths = @(
  'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
  'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'
)
$match = Get-ItemProperty -Path $paths -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -eq $env:TARGET_DISPLAY_NAME } | Select-Object -First 1
if ($null -eq $match) { Write-Output 'null'; exit 0 }
[PSCustomObject]@{
  DisplayName = $match.DisplayName
  DisplayVersion = $match.DisplayVersion
  InstallLocation = $match.InstallLocation
  UninstallString = $match.UninstallString
  QuietUninstallString = $match.QuietUninstallString
  PSPath = $match.PSPath
} | ConvertTo-Json -Compress
`;
  const stdout = runCommand('pwsh', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...stripSigningSecrets(process.env), TARGET_DISPLAY_NAME: displayName },
  });
  return stdout && stdout !== 'null' ? JSON.parse(stdout) : null;
}

export function parseUninstallCommand(uninstallString) {
  const trimmed = String(uninstallString ?? '').trim();
  if (!trimmed) throw new Error('Empty UninstallString in Windows registry.');
  if (trimmed.startsWith('"')) {
    const endQuote = trimmed.indexOf('"', 1);
    if (endQuote === -1) throw new Error(`Malformed quoted UninstallString: ${trimmed}`);
    const command = trimmed.slice(1, endQuote);
    const rest = trimmed.slice(endQuote + 1).trim();
    return { command, args: rest ? rest.split(/\s+/) : [] };
  }
  const exeMatch = trimmed.match(/^(.+?\.exe)(?:\s+(.*))?$/i);
  if (exeMatch) {
    const rest = (exeMatch[2] ?? '').trim();
    return { command: exeMatch[1], args: rest ? rest.split(/\s+/) : [] };
  }
  const [command, ...args] = trimmed.split(/\s+/);
  return { command, args };
}

async function launchAndInspectEdition({ electron, executablePath, extraArgs = [], options, testIdleMinutes, requireLive, timeoutMs }) {
  const overrideSymbol = conflictingAsset(options.asset.symbol);
  const env = { ...stripSigningSecrets(process.env), SCREENSAVER_ASSET: overrideSymbol };
  const app = await electron.launch({ executablePath, args: extraArgs, env, timeout: timeoutMs });
  const consoleErrors = [];
  const pageErrors = [];
  try {
    const runtime = await app.evaluate(({ app: electronApp, powerMonitor, screen }) => ({
      pid: process.pid,
      isPackaged: electronApp.isPackaged,
      name: electronApp.getName(),
      version: electronApp.getVersion(),
      userData: electronApp.getPath('userData'),
      sessionData: electronApp.getPath('sessionData'),
      idleSeconds: powerMonitor.getSystemIdleTime(),
      idleState: powerMonitor.getSystemIdleState(60),
      displays: screen.getAllDisplays().map((display) => ({ id: display.id, bounds: display.bounds, scaleFactor: display.scaleFactor })),
    }));
    if (!runtime.isPackaged) throw new Error(`${options.productName} launched with app.isPackaged=false.`);
    if (runtime.name !== options.productName) throw new Error(`Expected app name ${options.productName}; got ${runtime.name}.`);
    if (!runtime.userData.endsWith(options.appId)) throw new Error(`Expected userData ending in ${options.appId}; got ${runtime.userData}.`);
    if (!runtime.sessionData.startsWith(runtime.userData)) throw new Error(`Expected sessionData inside userData; got ${runtime.sessionData}.`);
    if (!Number.isInteger(runtime.idleSeconds) || runtime.idleSeconds < 0) throw new Error(`Invalid idleSeconds: ${runtime.idleSeconds}`);
    if (!['active', 'idle', 'locked', 'unknown'].includes(runtime.idleState)) throw new Error(`Unexpected idleState: ${runtime.idleState}`);
    if (!runtime.displays.length) throw new Error('Expected at least one display.');

    const page = await app.firstWindow({ timeout: timeoutMs });
    page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
    page.on('pageerror', (error) => { pageErrors.push(error.message); });
    await page.waitForLoadState('domcontentloaded', { timeout: timeoutMs });

    const domMeta = await waitFor(async () => {
      const data = await page.evaluate(() => {
        const main = document.querySelector('main.screensaver');
        if (!main) return null;
        return {
          asset: main.getAttribute('data-asset'),
          host: main.getAttribute('data-host'),
          title: document.title,
          url: location.href,
        };
      });
      return data?.asset ? data : null;
    }, timeoutMs, 250, `${options.asset.symbol} renderer mount`);

    if (domMeta.asset !== options.asset.symbol) {
      throw new Error(`Immutable edition check failed: expected ${options.asset.symbol} (override was ${overrideSymbol}), got ${domMeta.asset}.`);
    }
    if (domMeta.host !== 'desktop') {
      throw new Error(`Expected desktop host attribute; got ${domMeta.host}.`);
    }

    let market = null;
    try {
      market = await waitFor(async () => {
        const sample = await page.evaluate(() => {
          const priceEl = document.querySelector('[data-testid="header-price"]');
          const statusEl = document.querySelector('.connection-status');
          const price = Number(priceEl?.getAttribute('data-price') || '');
          const status = statusEl?.textContent?.trim() ?? '';
          return { price: Number.isFinite(price) && price > 0 ? price : null, status };
        });
        if (sample.price !== null && sample.status === 'Live') return sample;
        return null;
      }, Math.min(timeoutMs, 25_000), 400, `${options.asset.symbol} live quote`);
    } catch (error) {
      market = await page.evaluate(() => {
        const priceEl = document.querySelector('[data-testid="header-price"]');
        const statusEl = document.querySelector('.connection-status');
        const price = Number(priceEl?.getAttribute('data-price') || '');
        return { price: Number.isFinite(price) && price > 0 ? price : null, status: statusEl?.textContent?.trim() ?? '' };
      });
      if (requireLive) throw new Error(`${options.asset.symbol} did not reach Live quote (status=${market.status}, price=${market.price}): ${error.message}`);
    }

    const initialSettings = await page.evaluate(() => window.screensaver.getSettings());
    if (initialSettings.idleEnabled !== false || initialSettings.idleMinutes !== 5) {
      throw new Error(`Unexpected default settings for ${options.asset.symbol}: ${JSON.stringify(initialSettings)}`);
    }

    let trayAvailable = false;
    let trayError = null;
    try {
      const updated = await page.evaluate((minutes) => window.screensaver.setSettings({ idleEnabled: true, idleMinutes: minutes }), testIdleMinutes);
      if (updated.idleEnabled !== true || updated.idleMinutes !== testIdleMinutes) {
        throw new Error(`Unexpected updated settings: ${JSON.stringify(updated)}`);
      }
      trayAvailable = true;
    } catch (error) {
      trayError = error instanceof Error ? error.message : String(error);
      // If headless Linux has no system tray host, still verify preference persistence with idleEnabled=false.
      if (!trayError.includes('system tray is required')) throw error;
      const persisted = await page.evaluate((minutes) => window.screensaver.setSettings({ idleEnabled: false, idleMinutes: minutes }), testIdleMinutes);
      if (persisted.idleMinutes !== testIdleMinutes) throw new Error(`Failed to persist idleMinutes without tray: ${JSON.stringify(persisted)}`);
    }

    const prefsFile = path.join(runtime.userData, 'preferences.json');
    const savedPrefs = JSON.parse(await readFile(prefsFile, 'utf8'));
    if (savedPrefs.idleMinutes !== testIdleMinutes || savedPrefs.idleEnabled !== trayAvailable) {
      throw new Error(`preferences.json mismatch for ${options.asset.symbol}: ${JSON.stringify(savedPrefs)}`);
    }

    // Also verify invalid settings are rejected across IPC boundary.
    const rejectedInvalid = await page.evaluate(async () => {
      try {
        await window.screensaver.setSettings({ idleEnabled: false, idleMinutes: 999 });
        return false;
      } catch {
        return true;
      }
    });
    if (!rejectedInvalid) throw new Error('Expected invalid idleMinutes=999 to be rejected.');

    return {
      app,
      page,
      prefsFile,
      report: {
        asset: options.asset.symbol,
        productName: options.productName,
        appId: options.appId,
        executablePath,
        overrideIgnored: overrideSymbol,
        runtime,
        dom: domMeta,
        market,
        trayAvailable,
        trayError,
        savedPrefs,
        consoleErrors,
        pageErrors,
      },
    };
  } catch (error) {
    await app.close().catch(() => {});
    throw error;
  }
}

async function closeEditionSession(session) {
  // Disable idleEnabled before closing so window-all-closed exits cleanly.
  if (session.report.trayAvailable) {
    await session.page.evaluate(() => window.screensaver.setSettings({ idleEnabled: false, idleMinutes: 5 })).catch(() => {});
  }
  await session.app.close();
  if (session.report.consoleErrors.length || session.report.pageErrors.length) {
    throw new Error(`${session.report.asset} had renderer errors: console=${JSON.stringify(session.report.consoleErrors)} page=${JSON.stringify(session.report.pageErrors)}`);
  }
}

async function verifyWindows(plans, { electron, requireLive, timeoutMs }) {
  const installed = [];
  const artifacts = [];
  try {
    for (const { options, files } of plans) {
      const exe = files.find((file) => file.endsWith('.exe'));
      if (!exe || !(await exists(exe))) throw new Error(`Missing Windows installer for ${options.asset.symbol}: ${exe}`);
      const info = await stat(exe);
      artifacts.push({ asset: options.asset.symbol, format: 'exe', file: path.basename(exe), bytes: info.size, sha256: await sha256File(exe) });

      console.log(`Installing ${options.productName} silently from ${path.basename(exe)}...`);
      runCommand(exe, ['/S'], { timeout: 120_000 });

      const regEntry = await waitFor(() => queryWindowsUninstallEntry(options.productName), 30_000, 500, `${options.productName} Uninstall registry entry`);
      const uninstallCmd = parseUninstallCommand(regEntry.UninstallString);
      const installDir = regEntry.InstallLocation || path.dirname(uninstallCmd.command);
      const installedExe = path.join(installDir, `${options.identity}.exe`);
      await waitFor(() => exists(installedExe), 30_000, 500, `installed executable ${installedExe}`);
      installed.push({ options, regEntry, uninstallCmd, installDir, installedExe });
    }

    // Verify side-by-side install isolation before launching concurrently.
    const installDirs = new Set(installed.map((item) => item.installDir.toLowerCase()));
    if (installDirs.size !== installed.length) {
      throw new Error(`Side-by-side Windows editions collided on install directory: ${JSON.stringify([...installDirs])}`);
    }

    // Launch all installed editions CONCURRENTLY to prove real coexistence.
    const sessions = [];
    try {
      for (let i = 0; i < installed.length; i++) {
        const item = installed[i];
        console.log(`Launching installed ${item.options.productName} (${item.installedExe})...`);
        const session = await launchAndInspectEdition({
          electron,
          executablePath: item.installedExe,
          options: item.options,
          testIdleMinutes: TEST_IDLE_MINUTES[i % TEST_IDLE_MINUTES.length],
          requireLive,
          timeoutMs,
        });
        sessions.push(session);
      }

      // Cross-check concurrent isolation while all editions are alive simultaneously.
      const pids = new Set(sessions.map((s) => s.report.runtime.pid));
      const userDataDirs = new Set(sessions.map((s) => s.report.runtime.userData.toLowerCase()));
      if (pids.size !== sessions.length) throw new Error('Concurrent Windows editions did not run as distinct processes.');
      if (userDataDirs.size !== sessions.length) throw new Error('Concurrent Windows editions shared a userData directory.');
      for (const s of sessions) {
        const currentPrefs = JSON.parse(await readFile(s.prefsFile, 'utf8'));
        if (currentPrefs.idleMinutes !== s.report.savedPrefs.idleMinutes) {
          throw new Error(`Concurrent edition overwrote preferences for ${s.report.asset}.`);
        }
      }
      for (const s of sessions) await closeEditionSession(s);
    } finally {
      for (const s of sessions) await s.app.close().catch(() => {});
    }

    // Uninstall each edition via its registered NSIS uninstaller and confirm removal.
    const uninstallResults = [];
    for (const item of installed) {
      const { command: uninstaller, args: baseArgs } = item.uninstallCmd;
      if (!(await exists(uninstaller))) throw new Error(`Missing NSIS uninstaller at ${uninstaller}`);
      const uninstallArgs = baseArgs.includes('/S') ? baseArgs : [...baseArgs, '/S'];
      console.log(`Uninstalling ${item.options.productName} via ${uninstaller} ${uninstallArgs.join(' ')}...`);
      runCommand(uninstaller, uninstallArgs, { timeout: 120_000 });
      await waitFor(async () => !(await exists(item.installedExe)), 45_000, 500, `removal of ${item.installedExe}`);
      await waitFor(() => queryWindowsUninstallEntry(item.options.productName) === null, 30_000, 500, `removal of Uninstall registry key for ${item.options.productName}`);
      const prefsRetained = await exists(path.join(sessions.find((s) => s.report.asset === item.options.asset.symbol).report.runtime.userData, 'preferences.json'));
      uninstallResults.push({ asset: item.options.asset.symbol, uninstaller, args: uninstallArgs, executableRemoved: true, registryRemoved: true, preferencesRetained: prefsRetained });
    }

    // Clean up smoke-created userData directories after checking retention.
    for (const s of sessions) await rm(s.report.runtime.userData, { recursive: true, force: true }).catch(() => {});

    return {
      osVersion: `${os.type()} ${os.release()} (${os.version?.() ?? 'unknown'})`,
      arch: process.arch,
      artifacts,
      coexistenceVerified: installed.length >= 2,
      editions: sessions.map((s) => s.report),
      uninstall: uninstallResults,
      limitations: [
        'GitHub Actions windows-2025 provides a single virtual display; multi-monitor idle fullscreen spanning requires physical or multi-display Windows verification.',
        'Preview installers are unsigned; SmartScreen reputation and signed publisher prompts are tracked in #8.',
      ],
    };
  } catch (error) {
    // Best-effort cleanup of installed editions on failure.
    for (const item of installed) {
      try {
        const { command: uninstaller, args: baseArgs } = item.uninstallCmd;
        if (await exists(uninstaller)) runCommand(uninstaller, baseArgs.includes('/S') ? baseArgs : [...baseArgs, '/S'], { timeout: 60_000 });
      } catch { /* ignore */ }
    }
    throw error;
  }
}

async function verifyLinux(plans, { electron, requireLive, timeoutMs }) {
  const artifacts = [];
  const debPaths = [];
  const installedDebs = [];
  const tempDirs = [];

  try {
    for (const { options, files } of plans) {
      const deb = files.find((file) => file.endsWith('.deb'));
      const appImage = files.find((file) => file.endsWith('.AppImage'));
      if (!deb || !(await exists(deb))) throw new Error(`Missing Linux DEB for ${options.asset.symbol}: ${deb}`);
      if (!appImage || !(await exists(appImage))) throw new Error(`Missing Linux AppImage for ${options.asset.symbol}: ${appImage}`);
      const debStat = await stat(deb);
      const appImageStat = await stat(appImage);
      const appImageExecutableInitially = Boolean(appImageStat.mode & 0o111);
      const debControl = runCommand('dpkg-deb', ['--field', deb]);
      artifacts.push({
        asset: options.asset.symbol,
        deb: { file: path.basename(deb), bytes: debStat.size, sha256: await sha256File(deb), controlSummary: debControl.split('\n').filter((line) => /^(Package|Version|Architecture|Depends):/.test(line)) },
        appImage: { file: path.basename(appImage), bytes: appImageStat.size, sha256: await sha256File(appImage), modeOctal: (appImageStat.mode & 0o777).toString(8), executableInitially: appImageExecutableInitially },
      });
      debPaths.push({ options, deb, appImage });
    }

    // 1. Install all DEB packages via apt-get to validate real distribution dependencies.
    console.log(`Installing ${debPaths.length} DEB package(s) via sudo apt-get install...`);
    runCommand('sudo', ['apt-get', 'install', '-y', ...debPaths.map((item) => item.deb)], { timeout: 180_000 });

    for (const item of debPaths) {
      const installedBin = `/opt/${item.options.productName}/${item.options.identity}`;
      const desktopEntry = `/usr/share/applications/${item.options.identity}.desktop`;
      const chromeSandbox = `/opt/${item.options.productName}/chrome-sandbox`;
      const binStat = await stat(installedBin);
      if (!(binStat.mode & 0o111)) throw new Error(`Installed DEB binary is not executable: ${installedBin}`);
      if (!(await exists(desktopEntry))) throw new Error(`Missing installed .desktop entry: ${desktopEntry}`);
      const sandboxStat = await stat(chromeSandbox).catch(() => null);
      installedDebs.push({
        ...item,
        installedBin,
        desktopEntry,
        chromeSandboxMode: sandboxStat ? (sandboxStat.mode & 0o7777).toString(8) : null,
      });
    }

    // 2. Launch installed DEB editions CONCURRENTLY inside the X11 session.
    const debSessions = [];
    let debUsedNoSandbox = false;
    try {
      for (let i = 0; i < installedDebs.length; i++) {
        const item = installedDebs[i];
        console.log(`Launching installed DEB ${item.options.productName} (${item.installedBin})...`);
        let session;
        try {
          session = await launchAndInspectEdition({
            electron,
            executablePath: item.installedBin,
            extraArgs: ['--disable-gpu'],
            options: item.options,
            testIdleMinutes: TEST_IDLE_MINUTES[i % TEST_IDLE_MINUTES.length],
            requireLive,
            timeoutMs,
          });
        } catch (firstError) {
          // Ubuntu 24.04 AppArmor restricts unprivileged userns; check whether --no-sandbox is required.
          console.warn(`Direct DEB launch failed (${firstError.message}); retrying with --no-sandbox to record sandbox limitation...`);
          debUsedNoSandbox = true;
          session = await launchAndInspectEdition({
            electron,
            executablePath: item.installedBin,
            extraArgs: ['--no-sandbox', '--disable-gpu'],
            options: item.options,
            testIdleMinutes: TEST_IDLE_MINUTES[i % TEST_IDLE_MINUTES.length],
            requireLive,
            timeoutMs,
          });
        }
        debSessions.push(session);
      }

      const pids = new Set(debSessions.map((s) => s.report.runtime.pid));
      const userDataDirs = new Set(debSessions.map((s) => s.report.runtime.userData));
      if (pids.size !== debSessions.length) throw new Error('Concurrent Linux DEB editions did not run as distinct processes.');
      if (userDataDirs.size !== debSessions.length) throw new Error('Concurrent Linux DEB editions shared a userData directory.');
      for (const s of debSessions) {
        const currentPrefs = JSON.parse(await readFile(s.prefsFile, 'utf8'));
        if (currentPrefs.idleMinutes !== s.report.savedPrefs.idleMinutes) {
          throw new Error(`Concurrent Linux edition overwrote preferences for ${s.report.asset}.`);
        }
      }
      for (const s of debSessions) await closeEditionSession(s);
    } finally {
      for (const s of debSessions) await s.app.close().catch(() => {});
    }

    // 3. Uninstall DEB packages cleanly via dpkg -r and verify removal.
    const debUninstall = [];
    for (const item of installedDebs) {
      console.log(`Removing DEB package ${item.options.identity}...`);
      runCommand('sudo', ['dpkg', '-r', item.options.identity], { timeout: 60_000 });
      if (await exists(item.installedBin)) throw new Error(`DEB binary remained after dpkg -r: ${item.installedBin}`);
      if (await exists(item.desktopEntry)) throw new Error(`.desktop entry remained after dpkg -r: ${item.desktopEntry}`);
      debUninstall.push({ asset: item.options.asset.symbol, packageName: item.options.identity, binaryRemoved: true, desktopEntryRemoved: true });
    }
    for (const s of debSessions) await rm(s.report.runtime.userData, { recursive: true, force: true }).catch(() => {});

    // 4. Verify AppImage executable permissions, runtime extraction, and launch (BTC, or first edition).
    const appImageResults = [];
    for (let i = 0; i < debPaths.length; i++) {
      const item = debPaths[i];
      const workDir = await mkdtemp(path.join(os.tmpdir(), `bloxwap-appimage-${item.options.asset.slug}-`));
      tempDirs.push(workDir);
      const localAppImage = path.join(workDir, path.basename(item.appImage));
      await copyFile(item.appImage, localAppImage);
      await chmod(localAppImage, 0o755);
      console.log(`Extracting AppImage via runtime (${path.basename(localAppImage)} --appimage-extract)...`);
      runCommand(localAppImage, ['--appimage-extract'], { cwd: workDir, timeout: 60_000 });
      const appRun = path.join(workDir, 'squashfs-root', 'AppRun');
      if (!(await exists(appRun))) throw new Error(`Extracted AppImage missing AppRun: ${appRun}`);

      let appImageUsedNoSandbox = false;
      let session;
      try {
        session = await launchAndInspectEdition({
          electron,
          executablePath: appRun,
          extraArgs: ['--disable-gpu'],
          options: item.options,
          testIdleMinutes: TEST_IDLE_MINUTES[(i + 1) % TEST_IDLE_MINUTES.length],
          requireLive,
          timeoutMs,
        });
      } catch (firstError) {
        console.warn(`AppImage AppRun launch needed --no-sandbox (${firstError.message}); retrying...`);
        appImageUsedNoSandbox = true;
        session = await launchAndInspectEdition({
          electron,
          executablePath: appRun,
          extraArgs: ['--no-sandbox', '--disable-gpu'],
          options: item.options,
          testIdleMinutes: TEST_IDLE_MINUTES[(i + 1) % TEST_IDLE_MINUTES.length],
          requireLive,
          timeoutMs,
        });
      }
      try {
        await closeEditionSession(session);
        appImageResults.push({ ...session.report, usedNoSandbox: appImageUsedNoSandbox });
      } finally {
        await session.app.close().catch(() => {});
        await rm(session.report.runtime.userData, { recursive: true, force: true }).catch(() => {});
      }
    }

    const osRelease = await readFile('/etc/os-release', 'utf8').catch(() => '');
    const prettyName = osRelease.match(/^PRETTY_NAME="?([^"\n]+)"?/m)?.[1] ?? `${os.type()} ${os.release()}`;
    return {
      osVersion: `${prettyName} (kernel ${os.release()})`,
      arch: process.arch,
      session: { display: process.env.DISPLAY ?? null, sessionType: process.env.XDG_SESSION_TYPE ?? 'x11-xvfb', waylandDisplay: process.env.WAYLAND_DISPLAY ?? null },
      artifacts,
      coexistenceVerified: installedDebs.length >= 2,
      deb: {
        usedNoSandbox: debUsedNoSandbox,
        chromeSandboxModes: installedDebs.map((d) => ({ asset: d.options.asset.symbol, mode: d.chromeSandboxMode })),
        editions: debSessions.map((s) => s.report),
        uninstall: debUninstall,
      },
      appImage: {
        editions: appImageResults,
      },
      limitations: [
        'Verified in an X11 session (Xvfb + openbox + dbus-run-session) with a single virtual display; Wayland idle-detection limitations remain documented and multi-monitor fullscreen spanning requires a multi-display desktop.',
        'AppImage runtime tested via --appimage-extract + AppRun because CI runners do not always permit FUSE mounts.',
        ...(debUsedNoSandbox ? ['DEB launch required --no-sandbox on this CI runner (Ubuntu 24.04 AppArmor user-namespace restriction).'] : []),
      ],
    };
  } finally {
    // Best-effort cleanup of installed DEB packages and temp extraction dirs.
    for (const item of installedDebs) {
      spawnSync('sudo', ['dpkg', '-r', item.options.identity], { stdio: 'ignore' });
    }
    for (const dir of tempDirs) {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

export async function runDesktopSmoke(args = process.argv.slice(2)) {
  const options = parseSmokeArgs(args);
  const host = nativePlatform();
  if (host !== options.platform) {
    throw new Error(`Run ${options.platform} install verification on a native ${options.platform} host (this host is ${host}).`);
  }
  const plans = resolveArtifactPlans(options);
  const { _electron: electron } = await import('@playwright/test');
  const result = options.platform === 'windows'
    ? await verifyWindows(plans, { electron, requireLive: options.requireLive, timeoutMs: options.timeoutMs })
    : await verifyLinux(plans, { electron, requireLive: options.requireLive, timeoutMs: options.timeoutMs });

  const report = {
    schemaVersion: 1,
    verifiedAt: new Date().toISOString(),
    platform: options.platform,
    arch: options.arch,
    assets: options.assets,
    ...result,
  };
  const outputDirectory = path.resolve(options.output ?? path.join(PROJECT_ROOT, 'test-results', 'desktop-smoke', `${options.platform}-${options.arch}`));
  await mkdir(outputDirectory, { recursive: true });
  const reportPath = path.join(outputDirectory, 'report.json');
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`Native ${options.platform} distribution smoke passed (${options.assets.join(', ')}): ${reportPath}`);
  return report;
}

void runMain(import.meta.url, runDesktopSmoke);
