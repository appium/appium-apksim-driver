# Experimental WebView support

[Managed sessions](../README.md#managed-sessions) · [Compatibility](compatibility.md) · [WebView architecture](architecture.md#webview)

| Mode | App requirements | Contexts |
| --- | --- | --- |
| [Hybrid](#hybrid-app) | Include the Java helper in a test build | Native and web |
| [Instrumentation](#webview-only-instrumentation-for-an-unchanged-apk) | Install a runner signed with the same key as the app | Web only |

Export `DROIDSIM_WEBVIEW=1` **before** starting the managed Appium server.
Run the following commands from the repository root.

**Rebuild the test APK containing the helper or the separate runner APK
before using this driver.** The driver logs a warning when it authenticates an older helper. That helper can lose its only connection
after a timeout, leaving the web context unavailable or ending instrumentation.
In runner mode the target app itself needs no changes.

## Timeouts and replies

The session's `script` timeout applies only to Execute Script. Set it to
`null` to disable the script deadline. Internal commands such as finding
elements, clicking and reading page source have a separate 30-second timeout. They return the WebDriver `timeout` error.
Only Execute Script returns `script timeout`. If a script returns a Promise or
thenable, the driver waits for settlement within the same deadline. Rejections
are reported as JavaScript errors.

A timeout discards the late reply. It **does not guarantee cancellation**.
The helper can remove a task still queued on the Android UI thread. Once
submitted to the renderer, JavaScript may run even after the timeout.
Check the page state before retrying a click or other action with side effects.

For finite timeouts the driver gives the helper one extra second to report
the result before disconnecting an unresponsive socket. A reply larger than
32 MiB fails that command. The driver drains the reply so the next command
can use the same connection.

## Hybrid app

ApkSim uses a Java bridge for WebView automation. See
[Why the driver uses a Java bridge](architecture.md#why-the-driver-uses-a-java-bridge)
for the ChromeDriver connection tests and the limits of DevTools access.

Use a managed session with `appium:apksimWebView` set to `true`.
Include [ApkSimWebView.java](../android/webview/ApkSimWebView.java) **only in the test
build**. Call `io.appium.apksim.ApkSimWebView.attach(view)` on the UI thread
once for a JavaScript-enabled WebView. See [the example activity](../test/fixtures/webview/MainActivity.java).

The most recently attached WebView receives commands. When a second
activity closes and its WebView detaches, the driver returns to the
previous WebView if it is still attached. A detached view reconnects
when attached again. Use native Back to close an activity. WebView Back
navigates browser history.

On Linux and macOS the driver creates a Unix socket in a private directory
under `/tmp` and accepts at most 16 simultaneous connections. The helper
verifies the host with a fresh challenge before sending its session token.
Rebuild the test APK or runner to get this check. Older helpers can still
connect to the new driver but do not authenticate the host. Use the updated
driver with the new helper. The bridge allows Appium to execute scripts in
the page. Do not ship it in production.

Poll contexts for `WEBVIEW_<package>` and switch back with `NATIVE_APP`.
Supported operations include HTML source, URL, title, CSS, ID, class, tag and
XPath lookup, DOM click, input and textarea editing, Execute Script and
basic element state. The bridge uses JavaScript DOM events. It requires a page
that allows dynamic JavaScript evaluation. Only the top document of one WebView at a time
is supported. Frames, multiple tabs, callback-based Execute Async Script, WebView element screenshots
and unmodified APKs are outside this mode. The native context can still locate
the WebView container without the helper.

With the managed server running, build a debug APK using the example activity
as the launcher and run the end-to-end check.

```sh
node test/webview/smoke.mjs /path/to/webview-demo.apk
```

## WebView-only instrumentation for an unchanged APK

For your own application, install a separate Android instrumentation APK signed
with the same test key as the target app. The launcher activity must contain a JavaScript-enabled
WebView within 15 seconds. This session controls the first matching WebView.
It has no native socket or native context. Keep using the in-app helper for
hybrid tests. The test manifest must name the target application ID.

With Android SDK Platform 35, Build Tools 36.0.0 and the test signing credentials
in `TEST_KEYSTORE` and `TEST_STORE_PASS`, run the following in Bash. Use a
dedicated instance. The example application ID is `dev.example.webcheck`.
Set `APKSIM_APP` to the target APK path. The provider install is necessary on the tested CLI build under instrumentation.

```sh
export ANDROID_CLI_APKSIM=1 DROIDSIM_WEBVIEW=1
runner=$(bash android/webview/build-runner.sh dev.example.webcheck | tail -1)
provider="$HOME/.android/cli/packs/1.1.17205650/apksim/lib/apksim/webview/webview.apk"
for apk in "$APKSIM_APP" "$runner" "$provider"; do
  android --no-metrics apksim -- install --instance web-test "$apk"
done
```

Start the managed server from that environment. Use `appium:apksimInstance`
set to `web-test`, `appium:appPackage` set to the application ID and
`appium:apksimWebViewRunner` set to true. Omit `appium:app` and other launch
options. The example smoke test expects the DOM in [MainActivity.java](../test/fixtures/webview/MainActivity.java)
with the helper import and attach call removed.

```sh
APKSIM_WEB_RUNNER=web-test node test/webview/smoke.mjs
```

## Run the shared Ruby WebView test

The four [Android integration jobs](../.github/workflows/e2e.yml) run [examples/webview.rb](../examples/webview.rb) with
`appium_lib_core` against the same hybrid fixture. Only the
[capabilities](../examples/android.rb) vary. The test enters the WebView,
checks the title and source, finds elements by CSS and XPath, enters
Japanese text, clicks, clears the field and returns to the native context.

Install [the Ruby client](testing.md#run-the-same-ruby-test-on-both-drivers).
Set `APKSIM_APP` to the hybrid APK on the Appium server. The test fixture
enables WebView debugging for UiAutomator2. Use a compatible ChromeDriver
on the server. CI enables `uiautomator2:chromedriver_autodownload` on its
loopback-only Appium server.

```sh
ruby examples/webview.rb
AUTOMATION_NAME=UiAutomator2 ANDROID_SERIAL=emulator-5554 ruby examples/webview.rb
```

## Build the fixture and run WebView tests

After the Ruby test each ApkSim job runs [the Node smoke test](../test/webview/smoke.mjs) twice.
The hybrid test switches back to native UI. The instrumentation test uses a
separately signed runner and verifies that only the WebView context is available.
Both check DOM lookups, JavaScript execution, Unicode input and clicks.

Chromium requires host EGL and GLES libraries even in headless mode.
On Ubuntu 24.04 the CI job installs `libegl1`, `libegl-mesa0`, `libgles2`
and `libgl1-mesa-dri` and uses `LIBGL_ALWAYS_SOFTWARE=1`.

To reproduce this from the repository root, use the SDK and [test key](testing.md#compose-fixture)
from the Compose build and start the managed Appium server with `DROIDSIM_WEBVIEW=1`.
Set `WEBVIEW_PROVIDER` if your CLI pack stores `webview.apk` elsewhere.

```sh
export TEST_KEYSTORE="$PWD/.lab/build/test.keys"
export TEST_STORE_PASS=android
bash test/webview/run.sh
```
