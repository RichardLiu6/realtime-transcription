# ABL Translate — desktop app (macOS / Windows)

An [Electron](https://www.electronjs.org) shell around the live site
(`https://translate.americanbestlife.com`), like the Capacitor app in `mobile/`:
web updates reach the app at once. The shell adds what a browser tab can't do:

- **System audio** — the page's `getDisplayMedia` (收音来源 = 会议标签页 + 麦克风,
  shown in the app as 系统声音 + 麦克风) is answered in the main process
  (`session.setDisplayMediaRequestHandler`) with the primary screen and
  `audio: "loopback"`: everything the computer plays — the Zoom / Lark / Teams
  **desktop** apps included — is mixed with the microphone. No picker. The video
  track (1 fps) is never used.
  - Windows: WASAPI loopback (Windows 10+).
  - macOS: ScreenCaptureKit / CoreAudio tap (Electron 39+ uses the tap on macOS
    14.2+). Needs **Screen & System Audio Recording** (System Settings → Privacy
    & Security). It can't be requested in code: the first start shows a dialog
    with a button to that settings page; the user switches ABL Translate on and
    reopens the app. Microphone access is asked on launch.
- **Floating captions** — the page (`lib/captionWindow.ts`, branch
  `claude/floating-captions`) opens `window.open("about:blank", "abl-captions",
  "popup,width=900,height=180")` and renders the caption bar into it with a React
  portal. `setWindowOpenHandler` turns exactly that window name into a frameless,
  transparent, resizable overlay, `alwaysOnTop` at level `screen-saver`, visible
  on every Space / desktop and over full-screen apps (`visibleOnFullScreen`; on
  macOS an `NSPanel`, `type: "panel"`). It is dragged by its background
  (`-webkit-app-region: drag` in the overlay) and remembers its size and place
  (`userData/window-state.json`, with the main window's).
- **Links** — the site's own pages (a saved meeting opened from the status bar)
  open in an app window, where the login is; every other link opens in the
  system browser. Navigation away from the site is blocked the same way.
- **Login** — the session partition `persist:abl` keeps the 15-day `auth_token`
  cookie on disk between launches.
- **Page API** — a sandboxed preload (contextIsolation on, no Node in the page)
  exposes only `window.ablDesktop = { isElectron: true, platform, version }`.
- **Offline** — a small retry page (`src/offline.html`) when the site can't be reached.
- **Auto-update** — `electron-updater` from this repository's GitHub Releases
  (packaged builds only; checks at launch and every 4 h, installs on quit or
  "Restart now").

## Develop

```bash
cd desktop
npm install
npm start                                # the live site
ABL_URL=http://localhost:3000 npm start  # a local dev server (npm run dev at the repo root)
```

## Build

```bash
npm run dist:mac   # dist/ABL-Translate-<version>-mac-arm64.dmg and -mac-x64.dmg (+ .zip for updates)
npm run dist:win   # dist/ABL-Translate-<version>-win.exe (NSIS, x64; Windows on ARM runs it emulated)
```

macOS builds need a Mac, Windows builds Windows (or CI). GitHub Actions
(`.github/workflows/desktop.yml`) builds both on every push touching `desktop/`
and keeps them as artifacts (Actions → Desktop → the run → Artifacts):
`abl-translate-mac-apple-silicon` (M1 and later), `abl-translate-mac-intel`,
`abl-translate-windows`, one installer each, stored uncompressed.

Size: about 100 MB per installer. Electron ships its own Chromium; that is the
floor (a system-webview shell such as Tauri is ~10 MB, but macOS's WebKit
can't capture system audio through getDisplayMedia, which is why this is
Electron). A universal Mac app or a combined x64 + arm64 Windows installer
doubles it, so each chip gets its own download. Artifacts download from
GitHub's storage and need a GitHub login; for colleagues, publish a Release
(below) or put the installers on a company download link.

## Release (auto-update)

1. Bump `version` in `desktop/package.json`.
2. Tag and push: `git tag desktop-v0.2.0 && git push origin desktop-v0.2.0`.
3. The workflow builds, signs (if the secrets exist) and publishes a GitHub
   Release `desktop-v0.2.0` with the installers and `latest.yml` /
   `latest-mac.yml`. Installed apps pick it up within 4 h.

**The repository must be public for this feed**, or the app needs a GitHub
token to read releases (don't ship one inside the app). If it stays private,
switch `publish` in `electron-builder.yml` to `provider: generic` with a public
URL (e.g. a public "releases" repo, Vercel Blob, or S3) and upload the same files there.

## What the owner needs to provide

| What | For | Where |
|------|-----|-------|
| Apple Developer Program ($99/yr), a **Developer ID Application** certificate exported as .p12 | macOS signing (otherwise Gatekeeper blocks the app; auto-update on macOS requires a signed app) | Secrets `MAC_CSC_LINK` (base64 of the .p12) + `MAC_CSC_KEY_PASSWORD` |
| Apple ID + app-specific password + Team ID (or an App Store Connect API key) | Notarization | Secrets `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` |
| A Windows code-signing certificate (.pfx; OV/EV), or Azure Trusted Signing | Windows signing (otherwise SmartScreen warns "unknown publisher") | Secrets `WIN_CSC_LINK` + `WIN_CSC_KEY_PASSWORD` (Azure: `win.azureSignOptions` in `electron-builder.yml` instead) |
| Public releases (see above) | Auto-update | — |

Without them the CI builds are unsigned: fine for testing. macOS: right-click the
app → Open (or `xattr -dr com.apple.quarantine "/Applications/ABL Translate.app"`);
an unsigned app may lose its screen-recording permission after every update.
Windows: SmartScreen → More info → Run anyway.

## Notes and limits

- Loopback captures **all** computer sound (music, notifications too). Use
  headphones or keep 降噪 on, else the mic hears the speakers and voices come in twice.
- macOS 13–14.1 use ScreenCaptureKit audio; macOS 12 and earlier can't capture
  system audio (the build targets macOS 13+).
- The page's mic-level features (auto stop, meeting audio archive) work as in
  the browser; the archive records the mix.
- `desktop/` is excluded from the web app's tsconfig, ESLint and Vercel
  (`.vercelignore`), like `mobile/`.
- Open source looked at: `electron-audio-loopback` (only toggles the Chromium
  flags that Electron 39+ no longer needs on macOS 14.2+ — not used),
  `electron-overlay-window` (tracks a target window; not needed for a free
  floating bar), Daily's `electron-overlay` demo (the `setVisibleOnAllWorkspaces`
  + always-on-top pattern used here).
