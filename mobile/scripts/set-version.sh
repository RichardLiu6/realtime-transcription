#!/bin/sh
# Set the app version (the number people see: 1.1, 1.2 …) for iOS and
# Android together. Owner's rule 2026-12-04: every app release with native
# changes gets a new version; the build number (iOS: upload time, Android:
# CI run number) tells builds of one version apart. Web-only changes go live
# without a release.
#
#   mobile/scripts/set-version.sh 1.1
set -e
cd "$(dirname "$0")/.."
v="$1"
if ! echo "$v" | grep -Eq '^[0-9]+\.[0-9]+(\.[0-9]+)?$'; then
  echo "usage: $0 <version, e.g. 1.1>" >&2
  exit 2
fi
sed -i '' -E "s/MARKETING_VERSION = [0-9.]+;/MARKETING_VERSION = $v;/g" ios/App/App.xcodeproj/project.pbxproj
sed -i '' -E "s/versionName \"[0-9.]+\"/versionName \"$v\"/" android/app/build.gradle
echo "version $v:"
grep -m1 "MARKETING_VERSION" ios/App/App.xcodeproj/project.pbxproj
grep -m1 "versionName" android/app/build.gradle
