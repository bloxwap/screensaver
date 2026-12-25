import { runMain } from './lib/cli.mjs';

export const SIGNING_CHANNELS = ['preview', 'stable'];

const SIGNING_PLATFORMS = new Map([
  ['darwin', 'macos'], ['mac', 'macos'], ['macos', 'macos'],
  ['win32', 'windows'], ['win', 'windows'], ['windows', 'windows'],
  ['linux', 'linux'],
]);

export function signingPlatform(value) {
  const platform = SIGNING_PLATFORMS.get(value);
  if (!platform) throw new Error('Signing platform must be macos, windows, or linux.');
  return platform;
}

function present(env, key) { return typeof env[key] === 'string' && env[key].trim().length > 0; }

/** Check credential names only. Never return or log their contents. */
export function signingPreflight({ platform = process.platform, channel = process.env.SCREENSAVER_RELEASE_CHANNEL ?? 'preview', env = process.env } = {}) {
  platform = signingPlatform(platform);
  if (!SIGNING_CHANNELS.includes(channel)) throw new Error('Release channel must be preview or stable.');
  if (channel === 'preview' || platform === 'linux') return { platform, channel, signingRequired: false };

  const errors = [];
  const requireAll = (names) => {
    for (const name of names) if (!present(env, name)) errors.push(`Missing ${name}`);
  };
  if (platform === 'macos') {
    requireAll(['CSC_LINK', 'CSC_KEY_PASSWORD']);
    // The native Mac signer uses Apple ID, API key, then an existing profile.
    if (present(env, 'APPLE_ID') || present(env, 'APPLE_APP_SPECIFIC_PASSWORD')) {
      requireAll(['APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID']);
    } else if (['APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER'].some((name) => present(env, name))) {
      requireAll(['APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER']);
    } else if (!present(env, 'APPLE_KEYCHAIN_PROFILE')) {
      errors.push('Notarization requires APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID, or APPLE_API_KEY + APPLE_API_KEY_ID + APPLE_API_ISSUER, or APPLE_KEYCHAIN_PROFILE');
    }
  } else {
    if (!present(env, 'WIN_CSC_LINK') && !present(env, 'CSC_LINK')) errors.push('Missing WIN_CSC_LINK (or CSC_LINK)');
    if (!present(env, 'WIN_CSC_KEY_PASSWORD') && !present(env, 'CSC_KEY_PASSWORD')) errors.push('Missing WIN_CSC_KEY_PASSWORD (or CSC_KEY_PASSWORD)');
  }
  if (errors.length) throw new Error(`Stable ${platform} signing is not configured:\n${errors.map((error) => `- ${error}`).join('\n')}`);
  return { platform, channel, signingRequired: true };
}

/** Remove code-signing and notarization credentials from child process environments. */
export function stripSigningSecrets(env = process.env) {
  const result = { ...env };
  for (const key of Object.keys(result)) {
    if (/^(?:WIN_)?CSC_/.test(key) || /^APPLE_/.test(key) || /^AZURE_(?:TENANT_ID|CLIENT_ID|CLIENT_SECRET)$/.test(key)) delete result[key];
  }
  return result;
}

/** Preview builds must not pick up a developer's signing identity by accident. */
export function signingEnvironment({ channel = 'preview', env = process.env } = {}) {
  if (!SIGNING_CHANNELS.includes(channel)) throw new Error('Release channel must be preview or stable.');
  if (channel === 'preview') {
    return { ...stripSigningSecrets(env), SCREENSAVER_RELEASE_CHANNEL: channel, CSC_IDENTITY_AUTO_DISCOVERY: 'false' };
  }
  return { ...env, SCREENSAVER_RELEASE_CHANNEL: channel };
}

export function parseSigningArgs(argv, allowed = ['platform', 'channel']) {
  if (!Array.isArray(argv)) throw new Error('Invalid signing arguments. Supply named --platform, --channel, and, for verification, --directory values.');
  const args = {};
  for (let index = 0; index < argv.length; index++) {
    const raw = argv[index];
    const next = argv[index + 1];
    const name = typeof raw === 'string' ? raw.replace(/^--/, '') : '';
    if (typeof raw !== 'string' || !raw.startsWith('--') || !allowed.includes(name) || typeof next !== 'string' || !next || next.startsWith('--')) {
      throw new Error('Invalid signing arguments. Supply named --platform, --channel, and, for verification, --directory values.');
    }
    if (Object.hasOwn(args, name)) throw new Error(`Duplicate --${name} argument.`);
    args[name] = argv[++index];
  }
  return args;
}

export function main(args = process.argv.slice(2)) {
  const result = signingPreflight(parseSigningArgs(args));
  console.log(`${result.platform} ${result.channel}: ${result.signingRequired ? 'signing credentials configured; artifact verification still required' : 'no publisher-signing claim'}.`);
  return result;
}

void runMain(import.meta.url, main);
