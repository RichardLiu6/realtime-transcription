# ABL Translate — iOS / Android app

A [Capacitor](https://capacitorjs.com) shell around the live site
(`https://translate.americanbestlife.com`): web updates reach the app at once,
without a new app version. The native part adds what a web page can't do:
**recording with the screen locked or another app in front**.

- `NativeStt` plugin — microphone + WebSocket to the speech engine in native
  code; the page gets every engine message numbered and catches up after being
  suspended (JS side: `lib/native/stt.ts` in the web app).
  - iOS: `ios/App/App/NativeSttPlugin.swift` (AVAudioEngine, URLSessionWebSocketTask,
    background mode `audio`), registered in `MainViewController.swift`.
  - Android: `android/app/src/main/java/com/americanbestlife/translate/NativeSttPlugin.java`
    (AudioRecord, OkHttp) + `TranscriptionService.java` (foreground service of type
    microphone, ongoing notification) + a partial wake lock.
- iOS floating captions (Picture in Picture): `ios/App/App/CaptionPip.swift`.
  The page is suspended in the background, so native builds the sentences from
  the engine's Soniox messages and, only while the window shows, translates them
  through the site's `/api/translate` with the web view's login cookie. Opens with
  the 悬浮 button while recording, or by itself when the app leaves the screen.
  The simulator has no PiP: there the frame is drawn in a corner of the screen.
  Needs a TestFlight build with this file; older builds just don't show the button.
- In the app the 录音存档 (meeting audio) switch is hidden: the browser recorder
  needs the web microphone. Text is saved as usual.
- Neither platform lets an app record the other side of a phone / WeChat call.

## Builds

GitHub Actions build both on every push to `mobile/**` (or run them by hand
under Actions):

- **Mobile · Android** → artifact `abl-translate-android` (`app-debug.apk`).
- **Mobile · iOS** → compiles for the simulator, unsigned (checks the code).
- **iOS · TestFlight** (`.github/workflows/ios-testflight.yml`) → archives,
  signs and uploads a TestFlight build, no Mac needed. Run it by hand
  (Actions → iOS · TestFlight → Run workflow) or push a tag `ios-v…`.
  Needs three repository secrets (Settings → Secrets and variables →
  Actions) from an App Store Connect API key with the **Admin** role
  (App Store Connect → Users and Access → Integrations → App Store Connect
  API → Team Keys → +): `ASC_KEY_ID`, `ASC_ISSUER_ID` and `ASC_KEY_P8` (the
  whole content of the downloaded `AuthKey_<KeyID>.p8`, shown only once).

## Install

**Android**: download the APK from the latest *Mobile · Android* run, send it to
the phone, open it, allow "install unknown apps" when asked.

**iPhone (TestFlight, internal testing — up to 100 people, no App Review)**: the
*iOS · TestFlight* workflow above, or on a Mac with Xcode and the Apple developer
account:

1. `cd mobile && npm ci && scripts/ios-testflight.sh` — syncs, archives with
   automatic signing (team `WRR3ADG534`, build number = time) and uploads
   (`ios/ExportOptions.plist`). Xcode must be signed in to the account
   (Settings → Accounts) and the membership active. Or by hand in Xcode:
   Product → Archive → Distribute App → TestFlight & App Store → Upload.
2. App Store Connect → *ABL Translate* (app id 6820208548) → TestFlight → group
   *ABL Internal*: new builds are added after processing (~10 min). Internal
   testers must be App Store Connect users of the team (Users and Access →
   invite them first); they install the *TestFlight* app and accept the invitation.
3. Builds expire after 90 days: upload a new one before (only the shell; the
   site itself updates without it).

The bundle id is `com.americanbestlife.translate` (`capacitor.config.ts`).

## Changing things

- Site URL / app id: `capacitor.config.ts`, then `npx cap sync`.
- Icons and splash: generated (same design as the web icon) into
  `ios/App/App/Assets.xcassets` and `android/app/src/main/res`.
