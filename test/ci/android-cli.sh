#!/usr/bin/env bash
# Source this file to share the pinned CLI between E2E and the paired benchmark.
case "$PLATFORM" in
  linux_x86_64) SHA256="$ANDROID_CLI_LINUX_SHA256" ;;
  darwin_arm64) SHA256="$ANDROID_CLI_MACOS_SHA256" ;;
esac
test "$(uname -s | tr '[:upper:]' '[:lower:]')_$(uname -m)" = "$PLATFORM"
export ANDROID_CLI="$APPIUM_HOME/android"
curl -fsSL --retry 3 "https://dl.google.com/android/cli/$ANDROID_CLI_VERSION/$PLATFORM/android" -o "$ANDROID_CLI"
echo "$SHA256  $ANDROID_CLI" | shasum -a 256 -c -
chmod +x "$ANDROID_CLI"
ANDROID_CLI_APKSIM=1 "$ANDROID_CLI" --no-metrics apksim -- version
