<h1 align="center">Bloxwap Screensaver</h1>

<p align="center"><strong>Live Bitcoin, Solana, Ethereum, and Hyperliquid screensavers for macOS, Windows, Linux, and the web. <a href="https://bloxwap.github.io/screensaver/">Download or try the live preview</a>.</strong></p>

<p align="center">
  <a href="https://github.com/bloxwap/screensaver/releases"><img alt="GitHub release" src="https://img.shields.io/github/v/release/bloxwap/screensaver?include_prereleases&amp;style=flat-square&amp;color=blue"></a>
  <a href="https://github.com/bloxwap/screensaver/actions/workflows/desktop.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/bloxwap/screensaver/desktop.yml?branch=main&amp;label=CI&amp;style=flat-square"></a>
</p>

## Features

- **Four editions.** BTC, SOL, ETH, and HYPE each have a live order-book midpoint, rolling price readout, full-screen chart, and QR link to trade the asset on Bloxwap.
- **One shared renderer.** React and Vite power the browser PWA, the native macOS `ScreenSaverView`/`WKWebView` bundle, and the Windows/Linux Electron apps.
- **Display controls.** Live, 5-minute, 15-minute, and 1-hour views, fullscreen, feature-detected wake lock, keyboard-accessible controls, and reduced-motion support.
- **Honest market state.** Validated Hyperliquid updates reconnect automatically and expose delayed/offline status. Prices are never cached or fabricated; an interrupted session retains only its last observation with a visible status.
- **No account required.** Public market data needs no wallet, API key, backend, or runtime secrets.

## Installation

Choose an asset and operating system on the [download page](https://bloxwap.github.io/screensaver/). Downloads come from public GitHub Releases and need no GitHub sign-in. The page shows each available version, architecture, and signing status.

| Platform | Downloads and installation |
| --- | --- |
| macOS 13+ | Apple silicon (`arm64`) and Intel (`x64`) DMG/ZIP downloads contain a native `.saver`. Copy it into `~/Library/Screen Savers` for your account or `/Library/Screen Savers` for all users, then select it in macOS Screen Saver settings. |
| Windows | x64 desktop app installer. This is a standalone app, not a native `.scr` screensaver. |
| Linux | x64 AppImage and DEB desktop apps. Runtime, tray, and idle-detection support depend on the distribution and desktop session. |

Archived macOS downloads labeled **App** are older `0.1.x` desktop apps, not native screensavers. Quit and remove an old app separately before using the `0.2.x` `.saver`. See the [installation guide](https://bloxwap.github.io/screensaver/docs/installation/) for AppImage permissions, updates, removal, and archived-app installation.

## Release status

`0.2.1` is a public unsigned preview; operating systems may show publisher warnings or block installation. Stable macOS and Windows releases require signing and verification. See [GitHub Releases](https://github.com/bloxwap/screensaver/releases) and the [release guide](RELEASE.md).

macOS 13 is the native build target, not certification of every system version. Standalone native-bundle checks pass on macOS 15.7.9 and macOS 27.2.1, but direct `legacyScreenSaver` host testing on macOS 27.2.1 reproduced Apple's FB22353950 occlusion/freeze bug, leaving sustained rendering on macOS 26.4+ blocked on Apple's host fix. See the [macOS host compatibility note](https://bloxwap.github.io/screensaver/docs/troubleshooting/#macos-host-compatibility).

## Usage

### Browser and mobile

Open a [browser preview](https://bloxwap.github.io/screensaver/preview/) or add `?asset=BTC`, `?asset=SOL`, `?asset=ETH`, or `?asset=HYPE` to its URL. Move the pointer or tap to reveal the chart, installation, keep-awake, and fullscreen controls. Fresh prices require internet access and a synchronized device clock.

The PWA caches only the application shell after an initial online load. A cold offline launch has no price until it reconnects. Supported mobile browsers can add the preview to the Home Screen, but it launches manually and does not replace the device lock screen or system screensaver. Fullscreen and wake lock depend on browser and power-policy support.

### Desktop behavior

On macOS, the operating system owns activation, preview, dismissal, display placement, sleep, and locking; no Bloxwap tray process is required.

On Windows and Linux, optional idle activation starts disabled in the app's **Settings**. The app must remain running; closing its window leaves an enabled app in the system tray, where it can preview, reopen, or quit. Startup at login is not enabled automatically. Some Linux Wayland compositors do not expose system idle state.

## Documentation

Browse the [documentation](https://bloxwap.github.io/screensaver/docs/) for [installation](https://bloxwap.github.io/screensaver/docs/installation/), [preview controls](https://bloxwap.github.io/screensaver/docs/preview/), [desktop settings](https://bloxwap.github.io/screensaver/docs/settings/), [data and display](https://bloxwap.github.io/screensaver/docs/data-and-display/), [troubleshooting](https://bloxwap.github.io/screensaver/docs/troubleshooting/), [development](https://bloxwap.github.io/screensaver/docs/development/), and [releasing](https://bloxwap.github.io/screensaver/docs/releasing/).

The Markdown/MDX source lives in [`apps/docs/content/docs/`](apps/docs/content/docs/). Maintainers can also consult the [release guide](RELEASE.md) and [signing setup](.github/SIGNING.md).

## Development

Requires Bun and Node.js 24 or newer. This repository is a Bun workspace (`apps/docs/` contains the documentation and download website).

| Directory | Purpose |
| --- | --- |
| `src/` | Shared React and Vite screensaver renderer |
| `native/` | Native macOS `ScreenSaverView`/`WKWebView` `.saver` bundle source and smoke harness |
| `desktop/` | Windows and Linux Electron desktop shell and tray host |
| `apps/docs/` | Next.js and Fumadocs download and documentation website |
| `config/` | Edition asset catalog (`assets.json`), release manifest (`releases.json`), and font licenses (`licenses/`) |
| `scripts/` | Build, packaging, signing verification, and site-check scripts |
| `tests/` | Playwright browser and static-site verification suites |

```sh
bun install --frozen-lockfile
bun run dev
```

The renderer opens at `http://127.0.0.1:5173`; use the same `?asset=` query parameters as the hosted preview. Use `bun run preview` to serve the production renderer build locally, and `bun run docs:dev` to build and serve the complete website at `http://127.0.0.1:3907/screensaver/` (rerun its build after source changes).

Install Playwright browsers once before running the browser and site checks:

```sh
bunx playwright install chromium webkit
```

Run the standard verification checks from the repository root (always use `bun run test` rather than bare `bun test`):

```sh
bun run build
bun run test
bun run test:browser
bun run docs:check
bun run docs:build
bun run check:site
bun run test:site
```

Use `bun run coverage` to run the unit test suite with Node's coverage report.

### Desktop builds

```sh
bun run desktop:pack -- --asset BTC
bun run desktop:dist -- --asset SOL --arch arm64
```

Build on the target operating system. `--asset` accepts `BTC`, `SOL`, `ETH`, or `HYPE`. macOS builds require Xcode Command Line Tools and support `arm64` and `x64`; Windows and Linux target `x64`. The second example packages Solana's native macOS `.saver` in DMG and ZIP. Outputs are isolated by edition, OS, and architecture under `release/`. After building an unpacked macOS bundle for the current architecture, run `bun run test:macos -- --asset BTC --arch arm64` (or `--arch x64` on Intel) for the standalone native `ScreenSaverView`/`WKWebView` smoke check.

`bun run desktop` starts the Electron development host, not the native macOS distribution path. Native installation and the real macOS screensaver host need verification beyond browser tests and packaging. Release automation and its verification gates are documented in the [release guide](RELEASE.md).

## License

No license file is present in this checkout.
