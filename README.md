# @appium/apksim-driver

[![NPM version](http://img.shields.io/npm/v/@appium/apksim-driver.svg)](https://npmjs.org/package/@appium/apksim-driver)
[![Downloads](http://img.shields.io/npm/dm/@appium/apksim-driver.svg)](https://npmjs.org/package/@appium/apksim-driver)
[![Driver tests](https://github.com/appium/appium-apksim-driver/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/appium/appium-apksim-driver/actions/workflows/test.yml)

Run Android UI tests against the Android CLI APK simulator (ApkSim) with
Appium 4. The driver launches apps through the CLI and sends native commands
over a local Unix socket. Native sessions need no ADB or UiAutomator2 server.

**Experimental.** ApkSim is experimental and its undocumented socket protocol
may change. This driver will stay on **0.x** while ApkSim is experimental.
Starting with [0.1.0](docs/releases.md), breaking changes increment the minor
version (for example, 0.1.0 to 0.2.0). The earliest we will release
a stable driver (1.0.0) is when ApkSim itself reaches a stable release.

Use a trusted APK and client on a dedicated host. The simulator runs app code
on that host.

[Quick start](#install-and-run) · [UiAutomator2 compatibility](docs/compatibility.md) · [Ruby examples](docs/testing.md) · [All guides](#documentation)

## Requirements

| Component | Supported configuration |
| --- | --- |
| Host | Linux x64, macOS arm64 (Apple silicon), or Linux x64 inside WSL 2 |
| Node.js | 22.22.2+ on 22.x, 24.15+ on 24.x, or 26+. Unit tests run on all three lines. Android E2E uses Node.js 24. |
| Appium | 4.0.0 or later in the 4.x series. The checkout includes Appium as a development dependency. |
| [Android CLI](https://developer.android.com/tools/agents/android-cli/download) | Install a build with the experimental ApkSim command. CI uses 1.1.17205650. |

On macOS use native arm64 Node.js. Check that `node -p "process.platform + ' ' + process.arch"`
prints `darwin arm64`. On Windows run Node.js, Appium and Android CLI inside
the same WSL 2 distribution and keep the simulator home on its Linux filesystem.
Native Windows supports building, testing and registering the driver only.

## Install and run

After the first npm release, install the driver with Appium 4. Append
`@0.1.0` to the package name to pin the initial version.

```sh
appium driver install --source=npm @appium/apksim-driver
appium driver list --installed
appium driver doctor apksim
```

To run from source, use Bash and the same user and home directory for
Appium and Android CLI. The examples below use the checkout's Appium binary
and a separate driver installation directory. For an npm installation, use
`appium` in place of `npx --no-install appium` in the server commands and
keep the same `APPIUM_HOME` you used during installation.

```sh
git clone https://github.com/appium/appium-apksim-driver.git
cd appium-apksim-driver
ANDROID_CLI_APKSIM=1 android --no-metrics apksim -- version
npm install
npm run build
export APPIUM_HOME="$HOME/.appium-apksim"
npx --no-install appium driver install --source=local "$PWD"
npx --no-install appium driver list --installed
npx --no-install appium driver doctor apksim
```

For managed sessions, run Doctor in the same environment as the Appium
server. It checks the host, finds the Android CLI via `ANDROID_CLI` or
`android` on PATH, verifies instrumentation support and reports the ApkSim
version. It does not launch an app or require a running simulator.

You do not need to set `ANDROID_CLI_APKSIM=1` when starting Appium.
The driver sets it automatically for Android CLI child processes. Set it
when running `android apksim` directly, as in the version check above.

Check that the list includes `apksim`. Choose [managed launch](#managed-sessions)
for automated tests or [attach](#attach-to-a-running-app) to keep an app running.
Run the server command in the same shell. If you open another shell, set
`APPIUM_HOME` again and return to the checkout.

## Managed sessions

Use this mode to start and stop an app with each test. Only enable
`apksim_launch` for trusted clients. Appium finds the CLI via the server's
`ANDROID_CLI` environment variable or `android` on PATH.

```sh
npx --no-install appium --address 127.0.0.1 --use-drivers apksim --allow-insecure apksim:apksim_launch
```

Connect Appium Inspector or a WebDriver client to `http://127.0.0.1:4723`.
Replace the APK path with an absolute path on the **server**. Choose a
different instance name for each parallel session.

```json
{
  "platformName": "Android",
  "appium:automationName": "ApkSim",
  "appium:apksimInstance": "demo",
  "appium:app": "/absolute/path/to/demo.apk",
  "appium:noReset": false
}
```

This example starts clean and discards the temporary instance when the
session ends. Omit `appium:noReset` or set it to `true` to retain data in
the named instance. See [launch and reset behavior](docs/native.md#app-data)
before switching modes.

To try a complete test, [build the Compose fixture and run the Ruby example](docs/testing.md#compose-fixture).
The same test runs on UiAutomator2 by changing capabilities.

## Attach to a running app

Use this mode to keep the app running after the session ends. Start the
server without the launch feature.

```sh
npx --no-install appium --address 127.0.0.1 --use-drivers apksim
```

In another terminal, launch your app and leave it running. Skip this step
if you already have a running instance.

```sh
ANDROID_CLI_APKSIM=1 android --no-metrics apksim -- /absolute/path/to/demo.apk --instance demo --headless --timeout 600
```

Connect to the same server URL with the matching instance name. Omit both
`appium:app` and `appium:appPackage`. The driver checks
`~/.apksim/run/demo/control.sock` when the session starts.

```json
{
  "platformName": "Android",
  "appium:automationName": "ApkSim",
  "appium:apksimInstance": "demo"
}
```

## Documentation

| Task | Guide |
| --- | --- |
| Configure sessions and interact with native UI | [Capabilities](docs/native.md#managed-session-capabilities) · [Locators](docs/native.md#native-id-lookup) · [Actions](docs/native.md#actions) · [Recording](docs/native.md#screen-recording) |
| Share tests with UiAutomator2 | [Compatibility table](docs/compatibility.md) · [Pinch limitations](docs/compatibility.md#pinch-gestures) |
| Automate web content | [WebView setup and tests](docs/webview.md) |
| Run examples or reproduce CI | [Ruby and Node.js tests](docs/testing.md) · [Appium MCP](docs/testing.md#appium-mcp) · [Test environments](docs/testing.md#test-environments) |
| Evaluate performance | [Benchmark results](docs/comparisons.md) · [Reproduction steps](test/bench/README.md) · [Real apps and parallel sessions](docs/workloads.md) |
| Use Android CLI alongside Appium | [Hierarchy size and session conflicts](docs/android-cli.md) |
| Work on the driver | [Design principles](docs/design-principles.md) · [Architecture and modules](docs/architecture.md) · [Releases](docs/releases.md) |

## License

[Apache License 2.0](LICENSE)
