#!/bin/sh
# Archive the iOS app and upload it to TestFlight (App Store Connect app
# "ABL Translate", team WRR3ADG534). Needs Xcode signed in to the developer
# account (Xcode → Settings → Accounts). Build number = upload time.
#
#   scripts/ios-testflight.sh "what changed"
#
# Rule (owner, 2026-12-04): native changes since the last upload need a new
# version first (scripts/set-version.sh 1.2); each upload is logged in
# RELEASES.md (version, build, commit).
set -e
cd "$(dirname "$0")/.."
what="${1:?usage: $0 \"what changed\"}"
version=$(grep -m1 -oE 'MARKETING_VERSION = [0-9.]+' ios/App/App.xcodeproj/project.pbxproj | grep -oE '[0-9.]+$')
last=$(grep -E '^\| [0-9]' RELEASES.md | tail -1)
last_version=$(echo "$last" | awk -F'|' '{gsub(/ /,"",$2); print $2}')
last_commit=$(echo "$last" | awk -F'|' '{gsub(/ /,"",$5); print $5}')
if [ "$version" = "$last_version" ] && git rev-parse -q --verify "$last_commit^{commit}" >/dev/null &&
  ! git diff --quiet "$last_commit" HEAD -- ios android capacitor.config.ts package.json; then
  echo "Native code changed since $last_version ($last_commit) but the version is still $version." >&2
  echo "Set a new one first: scripts/set-version.sh <x.y>" >&2
  exit 1
fi
build="$(date +%Y%m%d%H%M)"
echo "Uploading version $version (build $build)"
npx cap sync ios
rm -rf build/App.xcarchive build/export
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Release \
  -destination 'generic/platform=iOS' -archivePath build/App.xcarchive \
  -allowProvisioningUpdates DEVELOPMENT_TEAM=WRR3ADG534 \
  CURRENT_PROJECT_VERSION="$build" archive
xcodebuild -exportArchive -archivePath build/App.xcarchive \
  -exportOptionsPlist ios/ExportOptions.plist -exportPath build/export \
  -allowProvisioningUpdates
commit=$(git rev-parse --short HEAD)
echo "| $version | $build | $(date +%Y-%m-%d) | $commit | $what |" >> RELEASES.md
echo "Uploaded version $version (build $build); logged in mobile/RELEASES.md — commit it."
