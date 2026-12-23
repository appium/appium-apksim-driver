# ApkSim Driver architecture

[All guides](../README.md#documentation)

ApkSim Driver is an experimental Appium 4 driver. The Android CLI launches
the app. For native UI operations, the driver sends commands directly to the
running simulator over a Unix socket. This path requires neither ADB nor
UiAutomator2 Server.

```mermaid
flowchart TD
    Client[WebDriver client] -->|HTTP| Server[Appium 4]
    Server --> Driver[ApkSim Driver]
    Driver -->|Packages and processes| Wrapper["@appium/apksim"]
    Wrapper --> CLI[Android CLI]
    CLI -->|Launch| Sim[ApkSim app process]
    Driver <-->|Native commands and replies| Socket[control.sock]
    Socket <--> Sim
    Driver <-->|Snapshots and locators| Tree[Node.js view tree]
    Tree <-->|General XPath| XPath[Session child process]
    Driver <-->|Optional authenticated socket| Helper[WebView helper]
    Helper -->|JavaScript| Web[Android WebView]
```

See [design principles](design-principles.md) for implementation decisions,
[UiAutomator2 compatibility](compatibility.md) for portability and
[benchmark comparisons](comparisons.md) for the separate UA2 test configurations.

## Module responsibilities

Start with [driver.ts](../lib/driver.ts) to trace a WebDriver request. It
defines the session driver and composes the command mixins into `ApkSimDriver`.
Each mixin declares which host methods and properties it needs. Screenshot
commands use the element mixin to resolve bounds before cropping.

| Module | What belongs here | Where the work continues |
| --- | --- | --- |
| [driver.ts](../lib/driver.ts) | Session setup and teardown, snapshot reuse, waits and action dispatch | Calls `launch.ts` for managed sessions and `webview.ts` for DOM operations. |
| [Command mixins](../lib/commands) | [Contexts](../lib/commands/context.ts), [element state](../lib/commands/element.ts), [text input](../lib/commands/input.ts) and [screenshots](../lib/commands/screenshot.ts) | Use the active session for native and WebView operations. |
| [device.ts](../lib/device.ts) | Display, keyboard, alerts, logs and app state | Uses the driver's active connection and tree. Calls the managed process handle to restart or stop an app. |
| [launch.ts](../lib/launch.ts) | Instance reservations, clean sessions, installation, startup readiness and process cleanup | Calls `@appium/apksim` for CLI operations. Returns a process handle to the driver. |
| [doctor.ts](../lib/doctor.ts) | Check managed session prerequisites without starting an app | Appium loads this check for `appium driver doctor apksim`. |
| [socket.ts](../lib/socket.ts) | Native socket paths, request framing, deadlines and reply validation | Returns bytes to the caller, which decodes the command-specific payload. |
| [source.ts](../lib/source.ts) | Snapshot traversal, clipping, native attributes, XML, locator matching and XPath caching | Returns matching tree items. The element registry assigns IDs and checks for stale references. |
| [xpath.ts](../lib/xpath.ts) | Per-session child process, request queue and timeout | [The evaluator](../lib/xpath-evaluator.ts) builds the DOM and returns matching view indices. |
| [elements.ts](../lib/elements.ts) | Stable IDs and stale reference detection | Resolves references against the current snapshot. |
| [gestures.ts](../lib/gestures.ts) | W3C action sequences and pinch gestures | Resolves origins with the registry and dispatches through the device. |
| [actions.ts](../lib/actions.ts) | Touch and key validation, pinch geometry and relative coordinates | Returns validated steps to the gesture executor. |
| [webview.ts](../lib/webview.ts) | Bridge authentication, DOM scripts, page-local element references and error translation | The Java helper evaluates the scripts in the target WebView. |
| [recording.ts](../lib/recording.ts) | Recording options, encoder lifetime, MP4 delivery and cleanup | Streams screenshots to FFmpeg or starts window capture through X11 or the [macOS helper](../macos/record.swift). |
| [display.ts](../lib/display.ts) | Private Linux display, authentication and window bounds | Launch creates the Xvfb display. The recorder uses it for window capture. |
| [constants.ts](../lib/constants.ts) | Shared limits, capability constraints, protocol identifiers and mappings | Command implementations apply these definitions to each session. |

For example, to change how a swipe starts at an element, update the live
bounds lookup in `gestures.ts`. To change how a later move is measured from
the previous pointer position, update `actions.ts`. Both paths use the same
native socket transport.

## Session ownership

| Mode | How to select it | Who owns the process? |
| --- | --- | --- |
| Attach | Supply `appium:apksimInstance` without `appium:app` or `appium:appPackage`. | The caller starts and stops the app. Session deletion leaves it running. |
| Managed native | Add a local APK path or an installed package. | The driver starts and stops the app. With `autoLaunch: false`, it waits for `activateApp`. |
| Managed hybrid | Add `appium:apksimWebView` and an app with the test helper. | The driver owns the app process and bridge. Native commands remain available in `NATIVE_APP`. |
| WebView runner | Use `appium:apksimWebViewRunner` with an installed package and a matching signed runner. | The driver owns the instrumentation process and bridge. Only the web context is available. |

Managed launch requires a host supported by `@appium/apksim` and the server feature
`--allow-insecure apksim:apksim_launch`. The APK runs code on the host.
Use trusted apps, restrict access to the server and assign a separate
instance to each parallel session. See [server setup](../README.md#managed-sessions).

## Launch and shutdown

In a [managed session](../lib/launch.ts), the driver uses `@appium/apksim`
1.2.0 or later for CLI checks, installation, package queries and process
management. It calls `startApp()` for APKs and installed packages and
`startInstrumentation()` for the WebView runner. Both receive bridge
credentials through the child environment when needed.

Managed launches keep a [limited set of host variables](../lib/launch.ts)
for the CLI, Android SDK, display, locale and user directories. The wrapper
merges the environment, so other inherited names can remain visible with
empty values. The driver adds session-specific bridge and display settings
last. XPath children receive only system root, locale and time zone settings.
This limits accidental disclosure. Managed apps still run as the host user.

For a native launch, `launch.ts` waits for a window with a root view. The driver
then applies device settings and checks the requested activity. On shutdown,
it requests `quit` over the control socket. For instrumentation, startup waits
for the bridge to connect and shutdown closes the bridge so the runner can finish.
Both modes use the process handle for final cleanup.

Native launch and configuration waits require a view root. Configuration
changes also require that root to belong to the focused window. During a
wait, the driver requests a fresh dump on every poll and skips parsing if
its bytes match the previous unsuccessful response. The polling intervals
remain 40 ms for native launch and 50 ms for configuration changes.

### Attaching and disconnecting

When attaching, [the driver](../lib/driver.ts) sends `ping` to
`~/.apksim/run/<instance>/control.sock` and expects `pong`. An unexpected
reply fails session creation. If the socket is missing, check the instance
name, the OS user and the home directory used by both processes. On Android
CLI 1.1.17205650, an instrumentation launch did not expose this socket.
The [WebView runner](#webview) waits for its own bridge instead.

Session deletion closes the connection and [clears element references,
the last view dump and the parsed tree](../lib/device.ts). Only managed
sessions stop the app process. After reattaching to a running app, locate
elements again even if the screen looks unchanged. The [device tests](../test/unit/device.test.ts)
check that an attached session cannot stop the caller's app.

The launcher passes arguments as an array. Supply raw paths to the API without
surrounding shell quotes. Installation and startup were verified on WSL 2 with
a filename containing spaces, both quote characters, `$HOME`, `&` and `;`.
When typing a command in a shell, follow that shell's quoting rules.

## Native commands

[The socket client](../lib/socket.ts) serializes native commands on a
session-owned Unix connection at `~/.apksim/run/<instance>/control.sock`.
Each command ends with a newline. The peer replies with `OK <byte count>`
and a newline followed by exactly that many bytes, or an `ERR` line.
Binary payloads can contain newlines. Reading to EOF would block reuse.

ApkSim accepts repeated commands but services only one connection at a
time. In a two-client check, the second ping waited 705 ms while the first
connection was held for 700 ms. The driver releases the socket after
10 ms idle or 40 ms of continuous use, whichever comes first. A command
already in progress finishes before release, so these are not hard bounds
on CLI latency. Launch probes and shutdown use one-shot connections.
App lifecycle changes and session deletion close the session socket.

The command timeout starts when the request enters the queue. If it
expires while queued, the driver rejects that request without sending
it or interrupting the active command.

After a disconnect the next command opens a new socket. If a reused
connection fails during a read, only `ping` and `dump-views` are eligible
for one retry on reset or broken pipe, within the original deadline.
An in-flight timeout, malformed frame or simulator error discards the connection.
An input command may already have taken effect when the reply is lost.
The driver reports that failure without replaying the gesture or typing.

See [socket performance and external command latency](comparisons.md#control-socket-reuse).

| WebDriver operation | Driver implementation |
| --- | --- |
| Page source, find, attributes | Fetch JSON with `dump-views`. Build the tree, serialize XML and evaluate locators in Node.js. Identical snapshots can reuse parsed data. |
| Current activity and package | Read the focused window using `windows`, with a hierarchy fallback. |
| Tap and W3C gestures | Resolve coordinates and timing, then send `input tap`, `input swipe`, `input pinch` or individual pointer events. |
| Text entry | Check IME readiness and send `input text` with a JSON-encoded string. This encoding belongs to the socket protocol. |
| Screenshot | Read PNG bytes from `screenshot` and encode the WebDriver response in Node.js. |
| App state | Check reachability with `ping`. Managed sessions can also query installed packages through the CLI. |

## From lookup to click

A native `findElement` followed by `click` illustrates which work happens in
Node.js and when the driver needs a new snapshot.

```mermaid
sequenceDiagram
    participant C as Client
    participant D as Driver
    participant S as ApkSim
    C->>D: Find element by ID
    D->>S: dump-views
    S-->>D: JSON window and view hierarchy
    D->>D: Match the ID and save path and identity
    D-->>C: WebDriver element reference
    C->>D: Click the reference
    D->>S: dump-views
    S-->>D: Current hierarchy
    alt Same element at the saved path
        D->>S: input tap at the current center
        S-->>D: Command result
        D-->>C: Success
    else Missing or changed identity
        D-->>C: Stale element reference
    end
```

Each lookup reads the socket even when the last result was cached.
[View change detection](#view-change-detection) explains why. A
byte-identical snapshot can reuse the parsed tree, XML and XPath document.
ID, class, named descendant paths and simple attribute comparisons scan
the tree directly. Native sessions start a child process asynchronously for
general XPath. It runs FontoXPath with an independent watchdog and keeps
one full DOM and one isolated subtree. Switching between them avoids
resending either unchanged input. Scoped queries always run again.
Only the last eligible document-wide
query can reuse its result. See [first and repeated XPath lookup times](comparisons.md#first-xpath-lookup-on-windows).

Each screenshot request captures a new PNG. Full-screen requests return
the original bytes as Base64. For an element at the origin, the driver
checks the captured PNG's header, dimensions and end marker. When the
element covers the entire frame, it returns the original bytes without
decoding the pixels. Otherwise it decodes, crops and losslessly encodes
the selected pixels.

For a W3C touch sequence, the driver validates all element origins against
one snapshot before sending input. It refreshes the snapshot for each
element-based gesture after a pause, an initial move delay or a previous
gesture. Viewport-only gestures need no view dump.

The driver caches 1,000 native element references and expands the cache for larger result sets. References include a
window and view path plus identity attributes. Recycled rows with identical
attributes can be ambiguous. Find elements again after scrolling or restarting.
A successful tap confirms command delivery. Wait for a visible app change
before asserting a result.

## WebView

[webview.ts](../lib/webview.ts) opens a separate authenticated socket and
sends JavaScript to [ApkSimWebView.java](../android/webview/ApkSimWebView.java).
The helper handles socket I/O on a worker thread and evaluates scripts on
the WebView's UI thread.

In hybrid mode the test app calls `attach`. In instrumentation mode
[WebViewRunner.java](../android/webview/WebViewRunner.java) launches the
activity, finds the first JavaScript-enabled WebView and attaches the same
helper. The runner finishes when the activity ends or the bridge closes.
The runner-only mode has no native control socket.

See [WebView setup](webview.md) for helper and signing requirements.

### Why the WebView helper and runner use Java

We chose Java to keep the bridge independent of the target app's Kotlin
toolchain. The [APK build script](../android/webview/build-apk.sh) compiles
the Java sources with `javac` against the Android SDK's `android.jar`, then
uses Android SDK Build Tools to package and sign the APK. This build needs
no Gradle or Kotlin compiler, and the bridge adds no `kotlin-stdlib` dependency
to the app or the instrumentation APK.

The [Compose test app](../test/fixtures/compose/build.gradle) uses Kotlin
and Gradle to exercise a typical Jetpack Compose project. Those dependencies
are confined to the fixture.

### Why the driver uses a Java bridge

The driver uses `WebView.evaluateJavascript()` because ChromeDriver could
not establish a DevTools session on the tested ApkSim build. The experimental
TCP proxy is separate from the driver and is not shipped in the npm package.

We enabled WebView debugging in a dedicated test APK on ApkSim API 37
(Android CLI 1.1.17205650, Ubuntu 24.04 under WSL 2). The app used WebView
145.0.7632.218. ChromeDriver 145.0.7632.117 ran on Windows.

| Connection path | Observed behavior |
| --- | --- |
| ChromeDriver Android session | ApkSim's `adbd` did not implement `ps`, so ChromeDriver could not discover the app PID. |
| Explicit `androidDeviceSocket` and `androidExecName` | ChromeDriver skipped PID discovery. ADB registered the forward, but `adbd` refused the `localabstract` connection when traffic arrived. |
| `debuggerAddress` through a loopback TCP proxy | The proxy connected to the WebView Unix socket. Chromium rejected the peer before returning an HTTP response to `/json/version` or `/json/list`. |

The same proxy received HTTP 200 from a control socket in the same APK.
The app reported UID/GID 10000/10000 and observed the proxy as 1000/1000.
Chromium's [Unix socket implementation](https://github.com/chromium/chromium/blob/145.0.7632.218/net/socket/unix_domain_server_socket_posix.cc)
reads the connecting process's credentials with `SO_PEERCRED`.
The [DevTools authorization check](https://github.com/chromium/chromium/blob/145.0.7632.218/content/browser/android/devtools_auth.cc)
requires matching peer UID and GID plus either the WebView process's UID
or an accepted Android account (`shell` or `root`). The proxy ran as a
regular WSL user with a different UID, which explains the rejection.

Revisit ChromeDriver when ApkSim provides an officially supported way for
the host to access WebView DevTools. Verify target discovery, create a
WebDriver session and repeat the [WebView smoke test's DOM assertions](../test/webview/smoke.mjs)
through ChromeDriver before replacing the bridge.

## View change detection

We checked the control socket of Android CLI 1.1.17205650 (ApkSim
0.1.0-bazel, Android 17 API 37, Linux headless). Neither the CLI nor
the socket help listed a view generation number, conditional read,
change subscription or incremental view dump.

On a stationary Compose screen, `dump-views --since 1` and
`dump-views --diff` returned the same full 16,950-byte payload as
`dump-views` and an unknown flag. A successful response alone does
not establish flag support. The socket rejected `view-generation`,
`view-changes`, `dump-views-diff` and `watch-views` as unknown commands.

To check whether cheaper state queries could replace a dump, we focused a
Compose editor, recorded the responses, entered text, then sampled again
after leaving the editor idle.

| Query | Observation |
| --- | --- |
| `display`, `windows` | Both stayed byte-identical while the text changed. Display configuration counters such as `configSeq` miss content edits. |
| `vsync`, `gpu`, `layers` | Responses changed while the view dump stayed identical. Rendering activity does not establish a hierarchy change. |
| `window` | Returned `none` in headless mode. |
| `input state` | Input counters cannot account for app-initiated updates. |

A 700-element File Manager screen produced a 1,501,096-byte payload.
Comparing bytes saves parsing work but still transfers the whole payload.
Sharing a snapshot during validation reduced two reads to one for a swipe
between two elements. See the [measurement procedure](../test/bench/README.md#view-dump-cost).
Revisit cross-command reuse if a future simulator can reliably report
changes to all visible attributes, bounds, focus and windows.

## Screen recording options

See [recording from Ruby](native.md#screen-recording) for client commands and options.

[ScreenRecorder](../lib/recording.ts) handles `mobile: startRecordingScreen`
and `mobile: stopRecordingScreen` through W3C Execute Script. Pass options
directly in the first argument, without an `options` wrapper. It keeps one temporary MP4 per session. Stopping returns Base64 for clips up to 64 MiB
or uploads to `remotePath` through Appium support (default PUT) when
`apksim:apksim_recording_upload` is enabled. Starting
again returns the previous recording unless `forceRestart` discards it.
The driver prepares the Base64 result or completes the upload before
starting the next encoder and its timer. A successful upload consumes the clip immediately.
For Base64, the driver keeps the file until the replacement starts successfully.

Reaching the time limit or calling `terminateApp` finalizes the file for
the next stop. Encoder failure removes the incomplete recording.
A normal recording stop or restart reports the failure to the client once.
App lifecycle operations, forced restarts and session deletion only log
a warning and continue. A subsequent stop with no new recording returns an empty string.
Deleting the session discards any pending recording. There is no audio or Android
`bugReport` overlay. WebView-only instrumentation lacks a control socket.

- **Headless (default)** streams PNGs to FFmpeg with backpressure, targeting
  2 fps. It requires no desktop access. Screenshots share the command socket.
  The constant-rate video can run short if commands prevent timely sampling.
- **Linux window** uses [a private Xvfb display](../lib/display.ts) per
  managed launch. FFmpeg captures the X11 window rectangle at 15 fps.
  Install `xvfb xauth x11-utils ffmpeg` on Ubuntu. WSLg can mount a
  read-only X11 socket directory. Use headless mode there.
- **macOS window** requires macOS 15+, Xcode command line tools, a graphical
  login and [Screen Recording permission](https://support.apple.com/guide/mac-help/control-access-to-screen-and-system-audio-recording-mchld6aa7d23/mac).
  The first window recording compiles [the Swift helper](../macos/record.swift)
  with `xcrun swiftc` before the 30-second first-frame wait. Compilation has a
  separate 120-second timeout. Sessions and server restarts reuse the binary
  in `~/Library/Caches/appium-apksim-driver` for the same architecture and
  Swift source hash. Deleting the cache forces a rebuild.
  The helper selects exactly one visible
  layer-zero window belonging to the launcher or its descendants. Missing
  permission or an ambiguous match fails the command. It never captures
  the desktop. [ScreenCaptureKit](https://developer.apple.com/videos/play/wwdc2024/10088/)
  writes H.264 MP4 at up to 15 fps and manages its own bit rate. Separate
  dialog windows are outside this filter.

Use `timeLimit` (1–1800 seconds, default 180) and `videoSize` (WIDTHxHEIGHT
with even dimensions from 2 to 4096). FFmpeg needs libx264 and accepts
`bitRate` (1–100,000,000 bits/s, default 4,000,000). Numeric strings are
accepted for the time limit and bit rate.
Window capture is opt-in at launch. Keep window geometry fixed during capture.

### Recording cost

Run [the benchmark](../test/bench/recording.mjs) with the Compose APK in
`APKSIM_APP` and Appium running. Set `APKSIM_WINDOW=0` or `1`, or set
`ANDROID_SERIALS` for UiAutomator2 with idle timeout zero. Each loop finds
and clicks a row, finds and reads its status, and checks fresh XML. After
warm-up, average two 3-second samples per state (off/on/on/off), excluding
start and stop. Output size is 540 × 1200. The Node.js benchmark uses
the Android `screenrecord` backend on UA2. The Ruby example uses
MediaProjection on UA2, so its recording cost can differ.

The table shows completed loops per second. Higher is better.

| Host and backend | Off (loops/s) | On (loops/s) | Change |
| --- | ---: | ---: | ---: |
| Ubuntu 24.04 CI, headless | 44.46 | 33.36 | −25.0% |
| Ubuntu 24.04 CI, Xvfb | 32.39 | 32.27 | −0.4% |
| macOS 15 arm64 CI, headless | 20.37 | 15.61 | −23.3% |
| macOS 15 arm64 CI, ScreenCaptureKit | 16.92 | 16.37 | −3.3% |
| Windows CI, WSL2 headless | 29.14 | 22.27 | −23.6% |
| Ubuntu 24.04 CI, API 35 emulator + UiAutomator2 | 7.89 | 7.71 | −2.3% |
| WSL2 local, headless | 46.74 | 41.66 | −10.9% |
| WSL2 local, isolated Xvfb | 30.17 | 32.02 | +6.1% |

[CI measurements](https://github.com/appium/appium-apksim-driver/actions/runs/50439639588)
use separate hosts. Compare within rows. Both window modes had a smaller
relative penalty, but similar throughput to headless while recording.
Choose window capture for smoother video and headless for simpler setup.
The local Xvfb run used a writable socket directory through proot. Window
rendering already affects the baseline. A small positive change in a short
run is not evidence of a speedup. CI prints timings without enforcing a
threshold. It also decodes the shared Ruby clip and checks for visible
changes away from system bars. macOS always exercises headless capture
and only runs the window test with permission.
