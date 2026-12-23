#!/usr/bin/env bash
# Run the same prebuilt fixtures on each Android backend.
set -euo pipefail
export APKSIM_APP="$PWD/fixtures/compose.apk"
gem install appium_lib_core -v "$APPIUM_LIB_CORE_VERSION" --no-document
if [[ "$AUTOMATION_NAME" == ApkSim ]]; then
  export APPIUM_HOME="$(mktemp -d)"
  export PATH="$PWD/node_modules/.bin:$PATH"
  source test/ci/android-cli.sh
  node node_modules/appium/index.js driver install --source=local "$PWD"
  node node_modules/appium/index.js driver doctor apksim
fi

args=(--address 127.0.0.1)
if [[ "$AUTOMATION_NAME" == UiAutomator2 ]]; then
  "$ANDROID_HOME/emulator/emulator" -avd compose -port 5554 -no-window -no-audio -no-snapshot \
    -no-boot-anim -memory 4096 -gpu swiftshader_indirect &
  emulator=$!
  args+=(--allow-insecure uiautomator2:chromedriver_autodownload)
  trap 'kill "$emulator" || true' EXIT
  timeout 240 bash -c 'until adb shell getprop sys.boot_completed 2>/dev/null | grep -q 1; do sleep 2; done'
  # Both fixtures are local. Keep background network activity out of the emulator.
  adb shell svc wifi disable
  adb shell svc data disable
  # Match phone-bars so bounds are comparable without coordinate offsets.
  adb shell wm size 1080x2400
  adb shell wm density 420
  # Show the software keyboard even when the AVD has a hardware keyboard.
  adb shell settings put secure show_ime_with_hard_keyboard 1
  adb shell input keyevent 82
else
  export DROIDSIM_WEBVIEW=1 LIBGL_ALWAYS_SOFTWARE=1
  args+=(--allow-insecure apksim:apksim_launch)
fi
appium "${args[@]}" &
server=$!
trap 'kill "$server" ${emulator:-} || true' EXIT
curl --retry 15 --retry-connrefused --retry-delay 1 -fsS http://127.0.0.1:4723/status
COMPOSE_SOURCE=compose.xml ruby examples/compose.rb
bash test/webview/run.sh "$PWD/fixtures"
bash test/ci/recording.sh
