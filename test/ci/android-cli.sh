#!/usr/bin/env bash
# Source this file to share the pinned CLI between E2E and the paired benchmark.
case "$PLATFORM" in
  linux_x86_64) SHA256=9f1f16d70fb7b760920750161a51d2b91f82af6493b04b8c06c6cad938d7bd3d ;;
  darwin_arm64) SHA256=700b00634cbf14b0c86772df34000cb4d4f3737adb155b50475b6a98f65651d5 ;;
esac
test "$(uname -s | tr '[:upper:]' '[:lower:]')_$(uname -m)" = "$PLATFORM"
export ANDROID_CLI="$APPIUM_HOME/android"
curl -fsSL --retry 3 "https://dl.google.com/android/cli/1.1.17205650/$PLATFORM/android" -o "$ANDROID_CLI"
echo "$SHA256  $ANDROID_CLI" | shasum -a 256 -c -
chmod +x "$ANDROID_CLI"
ANDROID_CLI_APKSIM=1 "$ANDROID_CLI" --no-metrics apksim -- version
