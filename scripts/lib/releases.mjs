import { createHash } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';

export const REPOSITORY = 'bloxwap/screensaver';
export const CATALOG = JSON.parse(readFileSync(new URL('../../config/assets.json', import.meta.url), 'utf8'));
export const EMPTY_MANIFEST = Object.freeze({ schemaVersion: 1, version: null, tag: null, publishedAt: null, releaseUrl: null, channel: 'unreleased', downloads: [] });
const TARGETS = Object.freeze([
  { platform: 'macos', arch: 'arm64', formats: ['dmg', 'zip'] },
  { platform: 'macos', arch: 'x64', formats: ['dmg', 'zip'] },
  { platform: 'windows', arch: 'x64', formats: ['exe'] },
  { platform: 'linux', arch: 'x64', formats: ['AppImage', 'deb'] },
]);
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const TAG = /^[0-9A-Za-z][0-9A-Za-z._-]{0,127}$/;
const SHA256 = /^[a-f0-9]{64}$/;

/** Schema 1 releases predating native Mac support are applications, regardless of OS. */
export function downloadKind(download) {
  if (!download || typeof download !== 'object') throw new Error('Invalid download entry');
  if (download.kind === undefined) return 'application';
  if (!['screensaver', 'application'].includes(download.kind)) throw new Error(`Invalid download kind: ${download.filename}`);
  return download.kind;
}

export function normalizeManifest(manifest, options) {
  validateManifest(manifest, options);
  return { ...manifest, downloads: manifest.downloads.map((download) => ({ ...download, kind: downloadKind(download) })) };
}

export function expectedDownloads(version, catalog = CATALOG) {
  if (typeof version !== 'string' || !VERSION.test(version)) throw new Error('Invalid release version');
  return catalog.flatMap((asset) => TARGETS.flatMap(({ platform, arch, formats }) => formats.map((format) => ({
    asset: asset.symbol, platform, arch, format,
    filename: `bloxwap-screensaver-${asset.slug}-${version}-${platform}-${arch}.${format}`,
  }))));
}

export function releaseAssetUrl(tag, filename, repository = REPOSITORY) {
  return `https://github.com/${repository}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(filename)}`;
}

/** Validate the complete public contract, including all 12 asset/OS choices and advertised architectures. */
export function validateManifest(manifest, { catalog = CATALOG, repository = REPOSITORY, requireCurrentKinds = false } = {}) {
  if (!manifest || typeof manifest !== 'object' || manifest.schemaVersion !== 1 || !Array.isArray(manifest.downloads)) throw new Error('Invalid release manifest schema');
  if (manifest.channel === 'unreleased') {
    if (manifest.downloads.length || ['version', 'tag', 'publishedAt', 'releaseUrl'].some((key) => manifest[key] !== null)) throw new Error('Unreleased manifest must contain no downloads or version');
    return manifest;
  }
  if (!['preview', 'stable'].includes(manifest.channel)) throw new Error('Invalid release channel');
  if (typeof manifest.tag !== 'string' || !TAG.test(manifest.tag)) throw new Error('Invalid release tag');
  if (typeof manifest.publishedAt !== 'string' || !Number.isFinite(Date.parse(manifest.publishedAt))) throw new Error('Missing release publication date');
  const expected = expectedDownloads(manifest.version, catalog);
  if (manifest.channel === 'stable' && (manifest.tag !== `v${manifest.version}` || manifest.version.includes('-'))) throw new Error('Stable tag must match the stable package version');
  if (manifest.releaseUrl !== `https://github.com/${repository}/releases/tag/${encodeURIComponent(manifest.tag)}`) throw new Error('Invalid release page URL');
  if (manifest.downloads.length !== expected.length) throw new Error(`Expected ${expected.length} installers, got ${manifest.downloads.length}`);
  const entries = new Map();
  const editionKinds = new Map();
  for (const download of manifest.downloads) {
    if (!download || typeof download.filename !== 'string' || entries.has(download.filename)) throw new Error('Duplicate or invalid installer filename');
    if (!Number.isSafeInteger(download.size) || download.size <= 0 || !SHA256.test(download.sha256)) throw new Error(`Invalid size/checksum: ${download.filename}`);
    if (typeof download.signed !== 'boolean') throw new Error(`Missing signing status: ${download.filename}`);
    const kind = downloadKind(download);
    if (kind === 'screensaver' && download.platform !== 'macos') throw new Error(`Only Mac supports native screensaver downloads: ${download.filename}`);
    if (requireCurrentKinds && download.kind !== (download.platform === 'macos' ? 'screensaver' : 'application')) throw new Error(`Current releases require an explicit ${download.platform === 'macos' ? 'screensaver' : 'application'} kind: ${download.filename}`);
    const edition = `${download.asset}/${download.platform}`;
    if (editionKinds.has(edition) && editionKinds.get(edition) !== kind) throw new Error(`Download formats or architectures disagree on kind: ${edition}`);
    editionKinds.set(edition, kind);
    if (download.url !== releaseAssetUrl(manifest.tag, download.filename, repository)) throw new Error(`Invalid public installer URL: ${download.filename}`);
    if (manifest.channel === 'stable' && download.platform !== 'linux' && !download.signed) throw new Error(`Stable installer is not signed: ${download.filename}`);
    entries.set(download.filename, download);
  }
  for (const item of expected) {
    const actual = entries.get(item.filename);
    if (!actual || ['asset', 'platform', 'arch', 'format'].some((key) => actual[key] !== item[key])) throw new Error(`Missing or mismatched installer: ${item.filename}`);
  }
  return manifest;
}

export async function sha256File(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  // electron-builder keeps unpacked executables beside the distributable installers.
  const files = await Promise.all(entries.map(async (entry) => {
    if (entry.isDirectory()) return /(?:\.app|\.saver|-unpacked)$/.test(entry.name) || /^(mac|mac-arm64|mac-x64|mac-universal)$/.test(entry.name) ? [] : walk(join(directory, entry.name));
    return entry.isFile() ? [join(directory, entry.name)] : [];
  }));
  return files.flat();
}

export async function createManifest({ directory, version, tag, channel, publishedAt = new Date().toISOString(), catalog = CATALOG, repository = REPOSITORY }) {
  const expected = expectedDownloads(version, catalog);
  const files = await walk(directory);
  const installers = new Map();
  const proofs = new Map();
  for (const file of files) {
    const name = basename(file);
    if (/\.(dmg|zip|exe|AppImage|deb)$/.test(name)) {
      if (installers.has(name)) throw new Error(`Duplicate installer: ${name}`);
      installers.set(name, file);
    }
    if (name === 'signing.json') {
      const report = JSON.parse(await readFile(file, 'utf8'));
      if (!report || typeof report !== 'object' || report.schemaVersion !== 1 || report.channel !== channel || !Array.isArray(report.files)) throw new Error(`Invalid signing report: ${file}`);
      for (const proof of report.files) {
        if (!proof || typeof proof !== 'object' || typeof proof.filename !== 'string') throw new Error(`Invalid signing evidence entry: ${file}`);
        if (proofs.has(proof.filename)) throw new Error(`Duplicate signing evidence: ${proof.filename}`);
        proofs.set(proof.filename, { ...proof, platform: report.platform, reportedAsset: report.asset, reportedVersion: report.version, reportedArch: report.arch });
      }
    }
  }
  if (installers.size !== expected.length) throw new Error(`Expected ${expected.length} installer files, got ${installers.size}`);
  const downloads = await Promise.all(expected.map(async (item) => {
    const file = installers.get(item.filename);
    if (!file) throw new Error(`Missing installer: ${item.filename}`);
    const proof = proofs.get(item.filename);
    const [sha256, fileStat] = await Promise.all([sha256File(file), stat(file)]);
    if (!proof || proof.sha256 !== sha256 || proof.platform !== item.platform || typeof proof.signed !== 'boolean') throw new Error(`Missing or mismatched signing evidence: ${item.filename}`);
    if (proof.reportedAsset !== item.asset || proof.reportedVersion !== version || proof.reportedArch !== item.arch) throw new Error(`Signing evidence identifies a different asset, version, or architecture: ${item.filename}`);
    const kind = item.platform === 'macos' ? 'screensaver' : 'application';
    if (proof.kind !== kind) throw new Error(`Signing evidence must identify an actual ${kind}: ${item.filename}`);
    if (item.platform === 'macos' && proof.verification !== 'embedded-screensaver') throw new Error(`Mac archive lacks verified embedded screensaver evidence: ${item.filename}`);
    if (channel === 'stable' && item.platform === 'macos' && (!proof.signed || !proof.notarized)) throw new Error(`Mac installer is not signed and notarized: ${item.filename}`);
    if (channel === 'stable' && item.platform === 'windows' && (!proof.signed || !proof.timestamped)) throw new Error(`Windows installer is not signed and timestamped: ${item.filename}`);
    return { ...item, kind: proof.kind, url: releaseAssetUrl(tag, item.filename, repository), size: fileStat.size, sha256, signed: proof.signed };
  }));
  return validateManifest({ schemaVersion: 1, version, tag, publishedAt, releaseUrl: `https://github.com/${repository}/releases/tag/${encodeURIComponent(tag)}`, channel, downloads }, { catalog, repository, requireCurrentKinds: true });
}

export function checksumText(manifest) {
  validateManifest(manifest);
  return manifest.downloads.map(({ sha256, filename }) => `${sha256}  ${filename}\n`).join('');
}

/** Cross-check the manifest against actual uploaded GitHub assets, never inferred URL templates alone. */
export function verifyReleaseAssets(manifest, release, { allowDraft = false } = {}) {
  validateManifest(manifest);
  if (manifest.channel === 'unreleased') throw new Error('Cannot verify release assets for an unreleased manifest');
  if (!release || typeof release !== 'object' || !Array.isArray(release.assets)) throw new Error('Invalid GitHub release payload');
  if (release.tag_name !== manifest.tag || Boolean(release.prerelease) !== (manifest.channel === 'preview')) throw new Error('Release channel/tag does not match manifest');
  const assets = new Map();
  for (const asset of release.assets) {
    if (asset && typeof asset === 'object' && typeof asset.name === 'string') assets.set(asset.name, asset);
  }
  for (const entry of manifest.downloads) {
    const asset = assets.get(entry.filename);
    // GitHub uses an untagged provisional URL until a newly created draft is published.
    // Permit only that exact repository/file form during explicit draft verification.
    const draftPrefix = `https://github.com/${REPOSITORY}/releases/download/`;
    const downloadUrl = typeof asset?.browser_download_url === 'string' ? asset.browser_download_url : '';
    const draftPath = downloadUrl.startsWith(draftPrefix) ? downloadUrl.slice(draftPrefix.length) : '';
    const provisionalTag = draftPath.split('/')[0];
    const draftUrlMatches = allowDraft && release.draft === true && /^untagged-[a-f0-9]+$/.test(provisionalTag)
      && draftPath === `${provisionalTag}/${encodeURIComponent(entry.filename)}`;
    if (!asset || asset.size !== entry.size || (downloadUrl !== entry.url && !draftUrlMatches) || asset.state !== 'uploaded') throw new Error(`Release asset missing or mismatched: ${entry.filename}`);
    if (draftUrlMatches && asset.digest !== `sha256:${entry.sha256}`) throw new Error(`Draft artifact checksum missing or mismatched: ${entry.filename}`);
    if (asset.digest && asset.digest !== `sha256:${entry.sha256}`) throw new Error(`Uploaded artifact checksum mismatch: ${entry.filename}`);
  }
  return true;
}

/** Decide whether a retry can safely continue without replacing public binaries. */
export function releaseResumeState(manifest, release, { sourceSha, tagCommitSha = null, publishedManifest = null } = {}) {
  validateManifest(manifest);
  if (manifest.channel === 'unreleased') throw new Error('Cannot resume or verify an unreleased manifest');
  if (!/^[a-f0-9]{40}$/.test(sourceSha ?? '')) throw new Error('Release recovery requires a full source commit SHA');
  if (!release) return 'create';
  if (typeof release !== 'object') throw new Error('Invalid GitHub release payload');
  if (release.tag_name !== manifest.tag || Boolean(release.prerelease) !== (manifest.channel === 'preview')) throw new Error('Existing release has a different tag or channel');
  if (release.draft) {
    if (release.target_commitish !== sourceSha && tagCommitSha !== sourceSha) throw new Error('Existing draft targets a different source commit');
    return 'resume-draft';
  }
  // target_commitish may be a moving branch name; resolve the actual tag commit.
  if (tagCommitSha !== sourceSha) throw new Error('Published release tag points to a different source commit');
  verifyReleaseAssets(manifest, release);
  if (!publishedManifest) throw new Error('Public release recovery requires its published manifest');
  validateManifest(publishedManifest);
  if (publishedManifest.tag !== manifest.tag || publishedManifest.version !== manifest.version || publishedManifest.channel !== manifest.channel) throw new Error('Published release metadata does not match the requested release');
  const publishedDownloads = new Map(publishedManifest.downloads.map((entry) => [entry.filename, entry]));
  for (const entry of manifest.downloads) {
    const uploaded = release.assets.find((asset) => asset && typeof asset === 'object' && asset.name === entry.filename);
    if (!uploaded || uploaded.digest !== `sha256:${entry.sha256}`) throw new Error(`Cannot prove the published artifact is unchanged: ${entry.filename}`);
    const published = publishedDownloads.get(entry.filename);
    if (!published || published.sha256 !== entry.sha256 || downloadKind(published) !== downloadKind(entry) || published.signed !== entry.signed) throw new Error(`Cannot change the kind or verification metadata of a public artifact: ${entry.filename}`);
  }
  return 'verified-public';
}

export function releaseNotes(manifest, sourceSha) {
  validateManifest(manifest);
  const mac = manifest.downloads.filter((entry) => entry.platform === 'macos');
  const nativeMac = mac.length > 0 && mac.every((entry) => downloadKind(entry) === 'screensaver');
  const legacyMac = mac.length > 0 && mac.every((entry) => downloadKind(entry) === 'application');
  const macDescription = nativeMac
    ? 'Mac downloads contain native .saver plugins for Apple Silicon and Intel. Install the plugin in macOS Screen Saver settings.'
    : legacyMac
      ? 'Mac downloads contain desktop applications for Apple Silicon and Intel with optional idle activation. They are not native macOS Screen Saver plugins.'
      : 'Mac download types are identified in the release manifest; choose the native .saver plugin or desktop application indicated for that edition.';
  const distribution = manifest.channel === 'preview'
    ? 'These preview builds are unsigned and have not been certified by Apple or Microsoft. Your operating system may require additional confirmation.'
    : 'Mac downloads are signed and notarized. Windows installers are signed and timestamped. Linux installers include SHA-256 checksums.';
  return `${manifest.channel === 'preview' ? 'Automated preview of ' : ''}Bloxwap Screensaver ${manifest.version}.\n\nFour editions: Bitcoin, Solana, Ethereum, and Hyperliquid.\n\n${macDescription}\nWindows and Linux downloads are x64 desktop applications with optional idle activation.\n\n${distribution}\n\nDownload and installation help: https://bloxwap.github.io/screensaver/\n\nAll ${manifest.downloads.length} downloads are accompanied by SHA256SUMS and release-manifest.json. Source: ${sourceSha}.\n`;
}
