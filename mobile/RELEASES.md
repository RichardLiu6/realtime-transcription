# App releases

Every iOS upload to TestFlight (`scripts/ios-testflight.sh` adds the row).
Version = what people see (1.1); build = upload time, tells builds apart.
Rule (owner, 2026-12-04): a release with native changes gets a new version
(`scripts/set-version.sh 1.2`); the upload script refuses otherwise.
Android APKs: GitHub Actions "Mobile · Android", version from build.gradle,
build = the run number (artifact `abl-translate-android-<version>-<run>`).

| Version | Build | Date | Commit | What |
|---|---|---|---|---|
| 1.0 | 202610080929 | 2026-10-08 | — | Presentation mode safe area |
| 1.0 | 202612022216 | 2026-12-02 | — | Top bar safe area, launch image |
| 1.0 | 202612031757 | 2026-12-03 | — | Lark sign-in kept in the web view |
| 1.0 | 202612041741 | 2026-12-04 | 089566f | Lark sign-in in the system sign-in sheet |
