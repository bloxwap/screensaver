import { spawnSync } from 'node:child_process';
import { runMain } from './lib/cli.mjs';
import { desktopOptions, desktopConfig, artifactNames, nativePlatform, parseDesktopArgs } from './lib/desktop-config.cjs';
import { buildMacOS, macOSBuildPlan } from './macos-build.mjs';
import { signingEnvironment, signingPreflight } from './signing-preflight.mjs';
import { stageDesktop } from './stage-desktop.mjs';

export async function buildDesktop(args = process.argv.slice(2), {
  hostPlatform = nativePlatform(),
  processPlatform = process.platform,
  run = spawnSync,
  buildMac = buildMacOS,
  stage = stageDesktop,
  packager,
} = {}) {
  const input = parseDesktopArgs(args);
  if (input.help) {
    console.log('Usage: node scripts/desktop-build.mjs [--asset BTC|SOL|ETH|HYPE] [--arch arm64|x64] [--platform macos|windows|linux] [--channel preview|stable] [--dir] [--skip-build] [--dry-run]');
    return;
  }
  const options = desktopOptions(input);
  if (input.dryRun) {
    const native = options.platform === 'macos' ? macOSBuildPlan(options) : null;
    console.log(JSON.stringify({ asset: options.asset.symbol, platform: options.platform, arch: options.arch, appId: options.appId, productName: options.productName, channel: options.channel, stageDirectory: native?.workDirectory ?? options.stageDirectory, outputDirectory: options.outputDirectory, artifacts: artifactNames(options), ...(native ? { kind: 'screensaver', bundle: native.bundle, principalClass: native.principalClass, minimumSystemVersion: '13.0' } : { kind: 'application' }) }, null, 2));
    return;
  }
  if (options.platform !== hostPlatform) {
    throw new Error(`Build ${options.platform} installers on a native ${options.platform} runner. This host is ${hostPlatform}.`);
  }
  await signingPreflight({ platform: options.platform, channel: options.channel });
  // Preview builds cannot accidentally consume a developer certificate present on
  // the host. This script is its own process, so sanitizing the environment here
  // does not change the shell or the next release job.
  const signingEnv = signingEnvironment({ channel: options.channel });
  for (const key of Object.keys(process.env)) if (!(key in signingEnv)) delete process.env[key];
  Object.assign(process.env, signingEnv, { SCREENSAVER_ASSET: options.asset.symbol, SCREENSAVER_PLATFORM: options.platform, SCREENSAVER_ARCH: options.arch, SCREENSAVER_RELEASE_CHANNEL: options.channel });
  if (!input.skipBuild) {
    const npmCLI = process.env.npm_execpath;
    const build = npmCLI
      ? /\.[cm]?js$/i.test(npmCLI)
        ? run(process.execPath, [npmCLI, 'run', 'build'], { cwd: options.projectRoot, stdio: 'inherit' })
        : run(npmCLI, ['run', 'build'], { cwd: options.projectRoot, stdio: 'inherit' })
      : run(processPlatform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build'], { cwd: options.projectRoot, stdio: 'inherit' });
    if (build.error) throw build.error;
    if (build.status !== 0) throw new Error(`Renderer build failed with exit code ${build.status ?? 'unknown'}.`);
  }
  if (options.platform === 'macos') {
    await buildMac({ ...options, dir: input.dir });
    return;
  }
  await stage(options);
  // Pass an explicit target and architecture: runner defaults must never silently
  // relabel a different architecture as the artifact requested by the release job.
  const { Arch, Platform, build } = packager ?? await import('electron-builder');
  const platform = { windows: Platform.WINDOWS, linux: Platform.LINUX }[options.platform];
  await build({ projectDir: options.projectRoot, config: desktopConfig(options), targets: platform.createTarget(input.dir ? 'dir' : null, Arch[options.arch]), publish: 'never' });
  console.log(`Built ${options.productName} for ${options.platform}/${options.arch}: ${options.outputDirectory}`);
}

void runMain(import.meta.url, buildDesktop);
