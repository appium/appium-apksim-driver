#!/usr/bin/env bash
set -euo pipefail
dir=$(mktemp -d)
trap 'rm -f "$dir/clip.mp4"; rmdir "$dir"' EXIT
export VIDEO_PATH="$dir/clip.mp4"
record() {
  export APKSIM_WINDOW="$1"
  ruby examples/recording.rb
  node test/ci/verify-recording.mjs "$VIDEO_PATH"
  node test/bench/recording.mjs
}

if [[ "$AUTOMATION_NAME" == UiAutomator2 ]]; then
  export ANDROID_SERIALS="$ANDROID_SERIAL"
  record 0
  exit
fi
record 0
if [[ "$(uname)" == Darwin ]]; then
  recorder=$(node --input-type=module -e '
    import {macRecorderPath} from "./build/lib/recording.js";
    process.stdout.write(await macRecorderPath());
  ')
  if "$recorder" --check; then
    record 1
  else
    status=$?
    [[ "$status" == 77 ]] || exit "$status"
    echo '::notice::Screen Recording permission missing. Verified headless recording only.'
  fi
elif ! grep -qi microsoft /proc/version; then
  record 1
fi
