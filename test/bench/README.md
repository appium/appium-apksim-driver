# Compose comparison

Run the same WebDriver commands through Appium CLI with three configurations.

- `socket` uses the installed ApkSim driver and a normal APK launch.
- `uia2` uses the Comparison adapter and UiAutomator2 Server 9.11.1 under
  instrumentation. The adapter forwards commands with Appium WebDriverProxy over
  localhost to port 6790. This isolates UI operations from ADB forwarding and
  the official UiAutomator2 driver's session bootstrap.
- `tuned` uses the same runner with `waitForIdleTimeout` set to 0 and read back.
  The Compose flow disables ID autocompletion for bare tags on both runner modes.

For the official UiAutomator2 driver on Android Emulator, run the
[shared Ruby test](../../docs/testing.md#run-the-same-ruby-test-on-both-drivers).

## Fixture

From the repository root, use PowerShell 7, a JDK 21 installation, Gradle
9.9.1, Android SDK platforms 35 and 37, and Build Tools 36.0.0. Set ANDROID_HOME.
The build script expects JUnit 4.13.2 in the Gradle cache and the APKs from
UiAutomator2 Server 9.11.1 under the default Appium home. Check the paths in
[build.ps1](build.ps1) if using a different layout. The script generates a
local test key and signs both APKs with it.

```powershell
./test/bench/build.ps1
```

The runner loads the Compose fixture's DEX files first to avoid a
Lifecycle.Event.Companion error in the older AndroidX classes bundled with
the server. Use the resulting APKs only in a dedicated test instance.

## Run

For independent Linux setup, run `npm install && npm run build` in the driver directory, then
register both the driver directory and its `test/bench` subdirectory with
`appium driver install --source=local` in an isolated APPIUM_HOME.
Run from the driver directory with the same user and environment.

```sh
export CLI="$PWD/node_modules/appium/index.js"
export ANDROID_CLI=/path/to/android
export APKSIM_APP="$PWD/test/fixtures/compose/build/outputs/apk/debug/compose-check-debug.apk"
export APKSIM_TEST_APP="$PWD/.lab/compose-runner.apk"
export APKSIM_RUNNER=io.appium.uiautomator2.server.test/androidx.test.runner.AndroidJUnitRunner
node test/bench/run.mjs 6 output.jsonl
node test/bench/report.mjs output.jsonl
```

Ports 4786 and 6790 must be free. To test the socket driver alone, append
`socket` to the run command. No runner or comparison adapter is required in
that mode. The benchmark leaves simulator data on disk.

## Measurement

Each mode gets a warm-up (index 0). The first mode rotates each round.
Each trial launches a new process and creates a new WebDriver session.
Startup and session management are excluded. The initial XML must contain Ready
and exclude Row 9. Input, clear, Unicode input and clicks include text readback.
Scroll uses a 450 ms finger movement followed by 600 ms of settling time. The
latter is included in total only. Selection includes finding and tapping row 9
and verifying Selected 9 in the status field. The PNG header and dimensions
are checked. The screen pixels and the entire XML trees are not compared.

## Additional checks

Use the environment from [Run](#run). Choose the commands for the check you need.

### Ruby and Node clients

```sh
gem install appium_lib_core -v 14.5.1 --no-document
APKSIM_BENCH=ruby node test/bench/run.mjs 3 ruby.jsonl
APKSIM_BENCH=node node test/bench/run.mjs 3 node.jsonl
node test/bench/client-report.mjs ruby.jsonl node.jsonl
```

### Lookup and source checks

```sh
APKSIM_BENCH=compat node test/bench/run.mjs 0 compat.jsonl
APKSIM_BENCH=xpath node test/bench/run.mjs 3 xpath.jsonl socket tuned
node test/bench/report.mjs xpath.jsonl
APKSIM_BENCH=lookup node test/bench/run.mjs 6 lookup.jsonl socket tuned
```

For Compose and Fossify XPath measurements, `exactFirstMs` records the first
request for the exact selector in a block. `exact` records the mean of the
next 20 requests in milliseconds. Other selectors follow the same convention.
The first request can reuse a document built by an earlier selector, so it
does not measure a cold start. Each trial uses the UA2 server adapter or the
ApkSim driver on the same simulator platform.

Set `APKSIM_SOURCE_DIR` to an empty directory to save XML. The compatibility
checks assume a 1080 × 2400 display at 420 dpi. The adapter bypasses the
official driver's implicit wait, so only the socket driver tests that timeout.

### Session and memory profiling

```sh
node test/bench/profile.mjs profile.jsonl 1,2,4 4
node test/bench/profile-report.mjs profile.jsonl
```

### Compare two builds

Use a trusted, compiled Appium 4 baseline. This check alternates requests
between two driver builds on ports 4795 and 4796 against one Compose instance.

```sh
node test/bench/paired.mjs /absolute/path/to/previous/build/lib/driver.js paired.jsonl
node test/bench/paired-report.mjs paired.jsonl
```

## Fossify XPath benchmarks

Use the environment and server APKs from the Compose setup. Place the upstream
`file-manager-17-foss-release.apk` and `calendar-25-foss-release.apk` under
`.lab/` as `files.apk` and `calendar.apk`. Run `./test/bench/build.ps1 -App files`
and `./test/bench/build.ps1 -App calendar` in PowerShell. This signs local test
copies with the same disposable key as the instrumentation runner. Use
isolated instances and the English locale. File Manager creates 180 empty
test folders in the new instance's virtual storage.

```sh
export APKSIM_APP="$PWD/.lab/files/app.apk" APKSIM_TEST_APP="$PWD/.lab/files-runner.apk"
APKSIM_BENCH=files APKSIM_BLOCKS=6 node test/bench/run.mjs 0 phone.jsonl socket tuned
APKSIM_BENCH=files APKSIM_BLOCKS=6 node test/bench/run.mjs 0 default.jsonl uia2
export APKSIM_APP="$PWD/.lab/calendar/app.apk" APKSIM_TEST_APP="$PWD/.lab/calendar-runner.apk"
APKSIM_BENCH=calendar node test/bench/run.mjs 3 months.jsonl tuned socket
```

### Tall screen comparison

For a 720 × 8000 display at 160 dpi, both backends need the same profile.
Android CLI 1.1.17205650 does not accept `--profile` with `am instrument`.
The following workaround changes only a private copy of the pack.

Use the File Manager environment above, with absolute paths for the Android
CLI and Appium entry point. Allow about 710 MB for the pack copy. In a
Linux shell, create a fresh test home and keep the original Appium driver
registry. Do not edit the installed pack.

```sh
(
  set -eu
  export APPIUM_HOME="${APPIUM_HOME:-$HOME/.appium}"
  packs=".android/cli/packs/1.1.17205650"
  lab=$(mktemp -d)
  echo "Test home: $lab"
  mkdir -p "$lab/$packs"
  cp -a "$HOME/$packs/apksim" "$lab/pack"
  ln -s "$lab/pack" "$lab/$packs/apksim"
  node --input-type=module - "$lab/pack/lib/apksim/config/profiles/phone.json" <<'JS'
import {readFileSync, writeFileSync, lstatSync} from 'node:fs';
const path = process.argv[2];
if (!lstatSync(path).isFile()) throw Error('Expected a regular profile file');
const phone = JSON.parse(readFileSync(path, 'utf8'));
writeFileSync(path, JSON.stringify({...phone, width: 720, height: 8000, densityDpi: 160}));
JS
  export HOME="$lab"
  unset APKSIM_PROFILE
  export APKSIM_APP="$PWD/.lab/files/app.apk" APKSIM_TEST_APP="$PWD/.lab/files-runner.apk"
  APKSIM_BENCH=files APKSIM_BLOCKS=6 APKSIM_BENCH_TIMEOUT=300 \
    node test/bench/run.mjs 0 tall.jsonl socket tuned uia2
)
```

Before comparing timings, check `bounds`, `items` and `namesHash` in every
block. The hash covers the ordered item labels from the XML. Each block also
checks that the number of labels matches the live XPath result count.

## View dump cost

Use a running Linux ApkSim instance with a stationary screen and at least
two visible text elements. Build the current driver and keep the previous
build in a separate directory with its dependencies available.

```sh
node test/bench/dump-cost.mjs "$INSTANCE"
node test/bench/dump-actions.mjs "$INSTANCE" /path/to/previous/build/lib/driver.js
```

The first script compares live requests with local socket replay and times
JSON parsing and tree construction separately. Replay is a reference cost,
not an exact measure of the simulator's transfer time.

The second alternates builds on the same screen and checks that both resolve
the same swipe coordinates. It reports dump count, payload bytes and time
to prepare a two-element swipe (six warmups, 30 measured pairs). It stops
before dispatching input, so the requested swipe duration is excluded.
