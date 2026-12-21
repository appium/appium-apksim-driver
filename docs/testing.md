# Running tests and examples

[Install the driver](../README.md#install-and-run) · [WebView tests](webview.md#run-the-shared-ruby-webview-test) · [Benchmark instructions](../test/bench/README.md)

Run commands from the repository root after `npm install`. Each command builds
the driver and tests with [strict TypeScript](../tsconfig.json).

| Command | Coverage |
| --- | --- |
| `npm run test:unit` | [Unit tests](../test/unit) without Android or a running Appium server |
| `npm run test:integration` | [Host integration tests](../test/integration) for sockets, the WebView bridge, recording delivery and launcher processes |
| `npm test` | Both suites, including the release version check |

For Android end-to-end (E2E) tests, use a dedicated test instance or emulator.

| Check | What you need |
| --- | --- |
| [Shared Ruby test](#run-the-same-ruby-test-on-both-drivers) | Compose APK, Ruby client and a server for the chosen driver |
| [Native compatibility](#sharing-a-native-test-with-uiautomator2) | Compose APK and Node.js |
| [App lifecycle](#app-lifecycle-checks) | A disposable installation with no data you need |
| [Appium MCP](#appium-mcp) | A running app and Appium server |
| [CI coverage](#test-environments) | Host matrix and pinned driver versions |

## Compose fixture

On Linux or macOS, use JDK 21, Gradle 9.9.1, Ruby 3.3
and the Android SDK command-line tools. Set `ANDROID_HOME` to the SDK
directory. From the repository root, create the fixture's debug key once
and build the APK.

```sh
sdkmanager "platforms;android-35" "platforms;android-37.0" "build-tools;36.0.0"
mkdir -p .lab/build
if [ ! -f .lab/build/test.keys ]; then
  keytool -genkeypair -keystore .lab/build/test.keys -storepass android -keypass android \
    -alias debug -keyalg RSA -dname CN=Test -validity 30
fi
gradle -p test/fixtures/compose assembleDebug
```

For ApkSim, start the [managed Appium server](../README.md#managed-sessions) using the same
`APPIUM_HOME` as the driver installation. Run the Ruby example below
from a separate terminal.

## Run the same Ruby test on both drivers

[examples/compose.rb](../examples/compose.rb) uses `appium_lib_core` with one
test body. It checks the foreground activity and package, element state,
page source, mobile and W3C pinches, a swipe, Japanese input, XPath and clear.
The same test calls `mobile: isAppInstalled`, `mobile: queryAppState`,
`mobile: terminateApp` and `mobile: activateApp` to verify that the app goes
from foreground to stopped and back. It finds the editor again after relaunch.

For `mobile: isKeyboardShown` and `mobile: hideKeyboard`, the test waits for
the keyboard to appear, dismisses it and checks that the text and activity
are unchanged. The Compose fixture has no custom key handler. See the
[Tab fallback and focus changes](native.md#device-commands). Enable the on-screen
keyboard on the Android emulator even if a hardware keyboard is attached,
as [CI does](../test/ci/run.sh).

Set `APKSIM_APP` to the absolute path of the Compose APK **on the Appium
server**. Both runs start with clean fixture data.

```sh
gem install appium_lib_core -v 14.5.1 --no-document
export APKSIM_APP="$PWD/test/fixtures/compose/build/outputs/apk/debug/compose-check-debug.apk"

# Managed ApkSim session
ruby examples/compose.rb

# UiAutomator2 on an Android device or emulator
AUTOMATION_NAME=UiAutomator2 ANDROID_SERIAL=emulator-5554 ruby examples/compose.rb
```

Set `APPIUM_URL` to the server for each run (default `http://127.0.0.1:4723`).
The second run requires a server with UiAutomator2 installed.
The [capability helper](../examples/android.rb) disables ID autocompletion
on UiAutomator2 for literal Compose tags.
Both runs should print `Sent: Hello 日本語` and exit successfully.
For video capture, see [screen recording](native.md#screen-recording).

## Sharing a native test with UiAutomator2

[The Compose compatibility test](../test/bench/native-compat.mjs) sends the same
WebDriver requests to either backend. Build the Compose fixture, start the
corresponding server and set `APPIUM_URL` if it is not on localhost:4723.
Use a dedicated test device. Both sessions request a clean app start.

For ApkSim, enable [managed launch](../README.md#managed-sessions) and pass the server-side APK path.

```sh
APPIUM_CAPS='{"platformName":"Android","appium:automationName":"ApkSim","appium:app":"/path/to/compose-check-debug.apk","appium:apksimInstance":"compat","appium:noReset":false}' node test/bench/native-compat.mjs
```

For UiAutomator2, replace the serial and APK path with the ones on its host.

```sh
APPIUM_CAPS='{"platformName":"Android","appium:automationName":"UiAutomator2","appium:app":"/path/to/compose-check-debug.apk","appium:udid":"emulator-5582","appium:noReset":false,"appium:settings[disableIdLocatorAutocompletion]":true}' node test/bench/native-compat.mjs
```

The Node.js test checks native attributes, activity and package names, Unicode input,
clear, and visible rows after relative and multi-step swipes.

### App lifecycle checks

Run `node test/bench/lifecycle.mjs` with the same APPIUM_CAPS examples above
in place of `node test/bench/native-compat.mjs`. Use a new ApkSim instance name
and a disposable Android emulator with no fixture data. The UiAutomator2 test
clears and uninstalls the fixture. Add `"appium:forceAppLaunch":true` and
`"appium:shouldTerminateApp":true` to its capabilities so each session starts
a new process even when retaining data.

See [lifecycle compatibility](compatibility.md#launch-and-lifecycle) for expected behavior.

## Appium MCP

[Launch the Compose APK and attach to it](../README.md#attach-to-a-running-app) using instance `demo`. Start
[Appium MCP](https://github.com/appium/appium-mcp) from an MCP client via
`npx -y appium-mcp@3.1.0`. This was tested over stdio with Node.js 24.24.0.
Use the remote WebDriver mode so the server can select the installed ApkSim driver.
In this example both processes use the same Linux loopback interface.

Call `appium_session_management` with the following arguments. Version 3.1.0
requires `capabilities` to be a JSON string. The platform inside it is Android.

```json
{
  "action": "create",
  "platform": "general",
  "remoteServerUrl": "http://127.0.0.1:4723",
  "capabilities": "{\"platformName\":\"Android\",\"appium:automationName\":\"ApkSim\",\"appium:apksimInstance\":\"demo\"}"
}
```

Try these tool calls on the [Compose fixture](../test/fixtures/compose).
Replace each placeholder with the elementId returned by the preceding lookup.

| Tool | Arguments |
| --- | --- |
| `appium_get_page_source` | `{}` |
| `appium_find_element` | `{"strategy":"id","selector":"editor"}` |
| `appium_set_value` | `{"elementUUID":"<editor>","text":"MCP 日本語"}` |
| `appium_find_element` | `{"strategy":"accessibility id","selector":"Send"}` |
| `appium_gesture` | `{"action":"tap","elementUUID":"<submit>"}` |
| `appium_find_element` | `{"strategy":"id","selector":"status"}` |
| `appium_get_text` | `{"elementUUID":"<status>"}` |
| `appium_get_window_size` | `{}` |
| `appium_perform_actions` | Use the [swipe payload](native.md#swipe-example) on the 1080 × 2400 fixture. |
| `appium_gesture` | `{"action":"scroll","direction":"up"}` |
| `appium_screenshot` | `{}` |
| `appium_session_management` | `{"action":"delete"}` |

Expect `Sent: MCP 日本語` from the status element. For exact scroll coordinates,
pass the [swipe example](native.md#swipe-example) to `appium_perform_actions`. Screenshots are
saved on the MCP host by default. Only tools backed by implemented driver
commands are supported.

## Test environments

The [driver workflow](../.github/workflows/test.yml) runs on pull requests,
pushes to `main` and manual dispatch. It checks unit tests on Node.js 22.22.2,
24 and 26 and runs both suites on Linux, macOS and Windows with Node.js 24.

The [Android E2E workflow](../.github/workflows/e2e.yml) runs only on pull requests.
New commits cancel the previous run for the same PR. It builds the test APKs once on
Ubuntu and shares them across the four Android jobs. Each job runs the
Ruby Compose, WebView and recording examples. The Compose and WebView
tests change only capabilities. The recording example selects the driver's
mobile commands. The ApkSim jobs check that a rejected recording restart
after `terminateApp` leaves the previous clip available. CI also [compares Compose page sources](compatibility.md#compose-page-source).

| Host | Driver and coverage |
| --- | --- |
| Ubuntu 24.04 x64 | ApkSim on the minimum supported Appium (4.0.0), hybrid and instrumentation WebView tests, headless and Xvfb recording |
| macOS 15 arm64 | Same ApkSim tests with headless recording and ScreenCaptureKit when permission is available |
| Windows Server 2025 x64 with WSL 2 | Ubuntu 24.04 x64, same ApkSim tests with headless recording only |
| Ubuntu 24.04 x64 with API 35 Android Emulator | UiAutomator2 7.0.0 on Appium 3.4.2, shared Ruby tests and recording benchmark |
| Windows Server 2025 x64 without WSL | TypeScript build, unit tests, unsupported-host error and local driver registration. Unix socket and launcher integration tests are skipped. |

The WSL job checks the Linux kernel version and runs Node.js, Ruby, Appium
and Android CLI inside the distribution. Performance results vary by host.
See [benchmark setups](comparisons.md) before comparing runs.

## Configuring Android CI

The [E2E workflow](../.github/workflows/e2e.yml) lists the defaults in its
top-level `env` block. Set a GitHub Actions repository variable of the same
name to override a default. For example, set `EMULATOR_API` to `36` to
change the UiAutomator2 emulator without changing the fixture builds.
Remove the override to restore the checked-in value.

| Component | Variables |
| --- | --- |
| Emulator system image and hardware | `EMULATOR_API`, `EMULATOR_TARGET`, `EMULATOR_ABI`, `EMULATOR_DEVICE` |
| WebView SDK and build tools | `ANDROID_PLATFORM` (e.g. `android-35`), `BUILD_TOOLS` |
| Compose compile SDK and build environment | `COMPOSE_SDK` (e.g. `37.0`), `JAVA_VERSION`, `GRADLE_VERSION` |
| ApkSim and benchmarks | Change `ANDROID_CLI_VERSION`, `ANDROID_CLI_LINUX_SHA256` and `ANDROID_CLI_MACOS_SHA256` together. WSL uses the Linux checksum. |
| Runtimes and Ruby client | `NODE_VERSION`, `WSL_NODE_VERSION` (full release), `RUBY_VERSION`, `APPIUM_LIB_CORE_VERSION`. WSL uses Ubuntu's Ruby package. |
| Appium servers and comparison driver | `MIN_APPIUM_VERSION` (also used by the Linux host tests), `UA2_APPIUM_VERSION`, `UA2_DRIVER_VERSION` |

The Android CLI build determines the ApkSim runtime. The emulator API
setting applies only to the Android Emulator.

## PR performance reports

The Android workflow compares the PR merge build with the exact base commit
on one Ubuntu x64 runner. Both drivers attach to the same live Compose app.
The [paired benchmark](../test/bench/paired.mjs) warms up both builds, then
alternates their order across four rounds of 25 requests per operation.
The table shows median and p95 HTTP latency in milliseconds. A positive
median change means a slower PR. Timings alone never fail the check.

Find the table in the Actions job summary and download the raw JSON lines
from the `apksim-latency` artifact for 14 days. For same-repository PRs,
the workflow updates one comment per PR. Fork and Dependabot runs use
the summary and artifact only. New runs measure both revisions again.
Stored samples are available for investigation and never supply the baseline.

## Diagnosing Windows launch failures

A successful driver registration on native Windows only verifies that
Appium can load the driver. During managed launch, `@appium/apksim` checks
host support **before** looking for the CLI. On native Windows it throws
`ApkSimEnvironmentError` with `Unsupported apksim host`. The driver reports
this to the client as `session not created` with the original message.

- For `Unsupported apksim host`, run Node.js, Appium and Android CLI in
  the same x64 Linux distribution under WSL 2. Check that
  `node -p "process.platform + ' ' + process.arch"` prints `linux x64`.
- For `Could not find the Android CLI executable`, check `ANDROID_CLI` and
  `PATH` in the Appium server's environment.

The [launcher test](../test/integration/launcher.test.ts) exercises the real platform
check on Windows and simulates an unsupported host elsewhere.
