<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo/banner-on-dark.svg">
    <img src="docs/logo/banner.svg" alt="FreeFBM" width="420">
  </picture>
</h1>

> An Electron application by [hidders](https://github.com/hidders)

[![Build and Release](https://github.com/hidders/freefbm/actions/workflows/build.yml/badge.svg)](https://github.com/hidders/freefbm/actions/workflows/build.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

---

## Download

Pre-built installers for all platforms are available on the [Releases](https://github.com/hidders/freefbm/releases) page.

| Platform | File |
|----------|------|
| macOS (Apple Silicon & Intel) | `FreeFBM-x.x.x-mac-*.dmg` |
| Windows | `FreeFBM-x.x.x-windows-setup.exe` |
| Linux | `FreeFBM-x.x.x-linux-x64.AppImage` or `.deb` |

### macOS: "FreeFBM is damaged and can't be opened"

The macOS build is not signed with an Apple Developer ID, so macOS may refuse to open it the first time, saying that it is damaged or that Apple cannot check it for malicious software. After copying FreeFBM to Applications, remove the quarantine flag in Terminal:

```bash
xattr -dr com.apple.quarantine /Applications/FreeFBM.app
```

If macOS only warns that it can't check the app, you can instead right-click (or Control-click) FreeFBM in Applications and choose **Open**, or allow it under System Settings › Privacy & Security.

---

## Development

### Prerequisites

- [Node.js](https://nodejs.org/) v20 or later
- npm v9 or later

### Install dependencies

```bash
npm install
```

### Run in development

```bash
npm start
```

### Build locally

```bash
# All platforms (requires appropriate OS or cross-compile toolchain)
npm run dist

# Per platform
npm run build:mac
npm run build:win
npm run build:linux
```

Build output is written to the `dist/` directory.

---

## Releasing

Releases are automated via GitHub Actions. To publish a new release:

1. Tag a commit following [semver](https://semver.org/):

   ```bash
   git tag v1.0.0
   git push origin v1.0.0
   ```

2. The workflow will build installers for all three platforms and publish them to a GitHub Release automatically.

Pre-release versions (e.g. `v1.0.0-beta.1`) are marked as pre-releases on GitHub.

---

## Code Signing (optional)

To enable code signing and notarization, add the following secrets to your GitHub repository:

**macOS:**
| Secret | Description |
|--------|-------------|
| `APPLE_CERTIFICATE` | Base64-encoded `.p12` Developer ID certificate |
| `APPLE_CERTIFICATE_PASSWORD` | Password for the `.p12` file |
| `APPLE_ID` | Your Apple ID email |
| `APPLE_APP_SPECIFIC_PASSWORD` | App-specific password for notarization |
| `APPLE_TEAM_ID` | Your Apple Developer Team ID |

Without these secrets, macOS builds will be unsigned. Users will need to remove the quarantine flag or allow the app via System Settings > Privacy & Security (see [Download](#download)). Every release's notes end with the same instructions, from `release-notes/macos-unsigned.md`.

**Windows:** Code signing can be added via the `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD` secrets using a standard `.p12` certificate.

---

## License

[MIT](LICENSE) © 2026 hidders

The diagram fonts are third-party and keep their own licences: Wine Tahoma (`src/assets/fonts/wine-tahoma/`, GNU LGPL 2.1 or later) and DejaVu Sans (`src/assets/fonts/dejavu-sans/`, Bitstream Vera licence). Each folder has its licence and a README; removing the Wine Tahoma folder leaves FreeFBM under the MIT licence only, drawing diagrams in DejaVu Sans.
