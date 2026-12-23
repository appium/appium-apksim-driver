# Native sessions and commands

[Start a session](../README.md#install-and-run) · [UiAutomator2 compatibility](compatibility.md) · [WebView](webview.md)

Use `platformName: Android`, `appium:automationName: ApkSim` and a unique
`appium:apksimInstance`. Attach to a running instance by omitting both
`appium:app` and `appium:appPackage`. For managed launch, supply an absolute
APK path in `appium:app` or an installed package name in `appium:appPackage`.
Enable `apksim:apksim_launch` on the server only for managed sessions.

## App data

The driver stops the managed process at session deletion. Data retention
depends on the capabilities below.

| Managed launch | Data visible to the session |
| --- | --- |
| `appium:noReset` omitted or true | The named instance retains data between sessions. |
| `appium:noReset: false` | A temporary instance starts clean from the supplied or previously installed standalone APK. |
| `appium:fullReset: true` | A temporary instance installs the supplied standalone APK. Requires `appium:app`. Omit noReset or set it to false. |

Deleting a clean session discards its temporary instance. Unlike a UiAutomator2
reset, this leaves the original installation and its data intact. A later
noReset session can still see the old data. Use noReset for installed split APKs.

## Managed session capabilities

These options apply to managed sessions. For `appium:apksimWebView` and
`appium:apksimWebViewRunner`, see [WebView modes](webview.md).

| Capability | Values |
| --- | --- |
| `appium:apksimWindow` | Launch with a window for higher frame rate recording (default false) |
| `appium:appActivity` | Initial activity, such as `.DetailActivity` or its fully qualified class name |
| `appium:appWaitActivity` | Comma-separated activity names with optional `*` wildcards (4096 characters total, no braces), such as `MainActivity`, `.MainActivity`, `com.example.MainActivity`, `com.example/.MainActivity` or `com.example.*Activity`. Relative names are tried against each wait package. Defaults to appActivity. |
| `appium:appWaitPackage` | Comma-separated list of acceptable focused packages. Defaults to appPackage. |
| `appium:appWaitDuration` | Activity wait in milliseconds after simulator startup (default 20000) |
| `appium:autoLaunch` | Set false to install without starting. Requires appPackage. |
| `appium:apksimProfile` | phone, [phone-bars](compatibility.md#compose-page-source), phone-small, tablet, foldable, tv, wear, auto |
| `appium:apksimNightMode` | true or false |
| `appium:apksimSensorPose` | portrait, reverse-portrait, landscape, reverse-landscape, flat, face-down |

Activity waits apply to the initial automatic launch. With
`appium:autoLaunch: false`, the driver installs a supplied APK or checks
the installed package. A later `activateApp` opens the launcher activity.
It does not select `appActivity` or repeat the initial activity wait.
The driver validates the profile and sensor pose before installation,
including for deferred launches.

## App lifecycle

Managed native sessions support `isAppInstalled` and report state 0 for
missing packages. For the session package, state 1 means stopped and 4 means
the control socket is reachable. ApkSim cannot distinguish Android background
states 2 and 3. Use `terminateApp` to stop the app and `activateApp` to open
its launcher after a stop or deferred start. Locate elements again after restarting.
The driver never replays commands that might have changed the app.

## Native ID lookup

ApkSim matches IDs exactly. Use the literal Compose test tag (for example,
`editor`) or the full Android resource ID (for example, `com.example:id/save`).
For shared tests, set `appium:settings[disableIdLocatorAutocompletion]` to
`true` only in the UiAutomator2 capabilities. ApkSim needs no extra setting.

## Elements and text

- Page source, full and element screenshots, text, attributes, displayed/enabled/selected states, element and window rectangles, and center tap.
- Root and child element lookup by id, accessibility id, class name or XPath. Compose test
  tags work as IDs when the parent enables `testTagsAsResourceId`. Use relative XPath such as `.//android.widget.TextView` inside an element. Both single and multiple element lookup honor the WebDriver implicit timeout.
- WebDriver send keys and clear for enabled EditText, AppCompatEditText, TextInputEditText and AutoCompleteTextView nodes, including Compose
  BasicTextField. The driver focuses the field, checks its IME connection and sends
  a JSON-quoted string. Clear uses the reported text length around the cursor.
  Masked editors and active selections may behave differently.
- Native `getAttribute` accepts case-insensitive names. `name` reads the text.
  Missing descriptions and hints return the string `"null"`. Unknown names,
  including `packageName` and `index`, return the WebDriver `unknown command`
  error. Use `package` for the package name. The XML still exposes `index`
  and uses the original attribute names and values for XPath.

If resizing or rotating the display moves an element outside the captured
frame, the element screenshot command returns `unable to capture screen`.
Wait for the layout to settle and locate the element again.

## Native windows

Page source and locators use the focused window by default. Set
`enableMultiWindows` to `true` via Appium settings to include background
windows. Back, active element and element name are supported.

The `mobile: getCurrentPackage` and `mobile: getCurrentActivity` commands infer
the component from the window title when available. Activities in the current
package use a leading dot, such as `.activities.MainActivity`. Other activities
keep their full class name.

## Device commands

Use `mobile: activateApp`, `mobile: terminateApp`, `mobile: queryAppState` and
`mobile: isAppInstalled` with `appId`. Termination waits for the managed process to
exit and ignores the optional UA2 timeout. `mobile: hideKeyboard` and
`mobile: isKeyboardShown` take no arguments.

Orientation and window resizing use the simulator display. Resizing requires
both dimensions (1–4096 px) with the window at the origin.

`mobile: isKeyboardShown` reports whether the host IME requests visibility.
If the keyboard is already hidden, `mobile: hideKeyboard` returns `false`
without sending keys. It returns `true` when it dismisses the keyboard.
Otherwise it sends Escape and waits up to 500 ms for the IME to dismiss.
If the request remains active, it sends Tab once and checks again. It reports
an unsupported operation if the keyboard stays visible. The driver avoids
Back because it can close the activity on ApkSim.

**Tab can move focus** to another field or control, trigger validation or
run an app's focus-change handlers. Another editor may keep the keyboard
open. Check focus before typing again. The driver leaves focus where the
app moved it because restoring focus can reopen the keyboard.

Native Android alerts support text, accept and dismiss using
framework resource IDs. Custom dialogs may need ordinary element commands.
Selenium log endpoints expose up to 500 recent logcat lines per read with
retrieval timestamps. Repeated reads compare overlapping log buffers.

## Actions

- W3C actions require `NATIVE_APP`. In a WebView, use element commands for clicks and text input.
- Single-finger W3C actions use one touch source and button 0. Start each gesture
  with a viewport or native element move, then press, move or pause as
  needed, and release. While pressed, `origin: "pointer"` adds offsets to the
  previous position. Move and pause durations are limited to 0–5000 ms each.
  The driver does not retain pointer coordinates across gestures.
- Keyboard actions accept one source, including pauses and grouped keyDowns
  followed by matching keyUps. Native element send keys also translates the
  special keys below. WebView fields accept literal text only.
  Printable characters use the simulator's text input. Special keys include
  Backspace, Tab, Enter, Escape, Space, arrows and Delete. Modifier chords
  and holding keys between commands are unsupported.
- Native pinches accept `mobile: pinchOpenGesture` and `mobile: pinchCloseGesture`.
  Supply `percent` in (0, 1] and either `elementId` or `left`, `top`, `width`, `height`.
  Optional `speed` is in pixels per second and defaults to 1000 × display density.
  ApkSim moves two fingers horizontally around the area center. The outer
  radius uses the requested fraction of the available horizontal radius.
  The inner radius is one pixel. Durations over 5000 ms are rejected.
- For a W3C pinch use two distinct touch IDs. Each finger moves to its
  start, presses button 0, moves once for the same duration, then releases.
  Both fingers must stay at the same Y coordinate and move symmetrically
  about a fixed integer center without meeting or crossing. See the
  [shared Ruby example](../examples/compose.rb) and [multi-touch limits](compatibility.md#pinch-gestures).

### Swipe example

Send this payload to `POST /session/{sessionId}/actions`.

```json
{"actions":[{"type":"pointer","id":"finger","parameters":{"pointerType":"touch"},"actions":[
  {"type":"pointerMove","origin":"viewport","x":500,"y":1400,"duration":0},
  {"type":"pointerDown","button":0},
  {"type":"pointerMove","origin":"viewport","x":500,"y":600,"duration":450},
  {"type":"pointerUp","button":0}
]}]}
```

## Page source compatibility

Wait explicitly for UI changes and find list rows again after scrolling.
The driver checks the view path and identity attributes such as row text
to detect recycled views. Identical rows can be ambiguous. The element
cache holds 1,000 references or the latest batch, whichever is larger.

Each native element search requests a fresh view dump. Byte-identical
replies reuse the parsed tree and any generated XML or XPath document.
The driver can reuse one previous document-wide XPath result for stable
expressions. Scoped searches and time-dependent queries are evaluated
again. Native ID and class lookups do not require a DOM. Simple descendant
paths can skip the DOM for a tag name alone or a literal attribute equality
optionally followed by another equality, `and not(A)` or `and not(A or B)`.
A and B must also be literal attribute equalities. Other native expressions
use `fontoxpath`, including `matches()` with two arguments and `ends-with()`.
Class names and supported functions can differ from UiAutomator2.
Native XPath rejects integer ranges (the `to` operator) and selectors longer
than 16,384 UTF-16 code units. It also rejects FontoXPath extension functions
and `function-lookup` to prevent dynamic evaluation of unchecked selectors.
Native sessions start a FontoXPath child process asynchronously during setup
with a 256 MiB V8 old-space limit. An early query can wait for startup.
Both the driver and an independent watchdog in the child
enforce a five-second evaluation timeout. A timeout or process failure returns
an invalid selector error. The next query can start a fresh process. The child
remains available until the session ends. Only accept selectors from trusted clients.

See [first and repeated XPath lookup times](comparisons.md#first-xpath-lookup-on-windows).

The driver clips child rectangles to visible parent bounds, filters empty
Compose interop hosts and maps DecorView and AndroidComposeView to the widget
classes seen in UI Automator. Package is derived from the window title when
possible. Missing Compose scrollability is inferred from child overflow.
Focusable and long-clickable may also be inferred. These approximations can
differ from Android accessibility semantics. Do not rely on absolute paths,
drawing order, accessibility metadata or window IDs being identical.

## Screen recording

Install FFmpeg with libx264 on the Appium host for headless ApkSim recording.
Follow the [Compose setup](testing.md#run-the-same-ruby-test-on-both-drivers), then run
`ruby examples/recording.rb` to write `recording.mp4` on either driver.

```ruby
require 'base64'

# ApkSim
driver.execute_script('mobile: startRecordingScreen', {videoSize: '540x1200', timeLimit: 30})
# Perform actions here.
video = driver.execute_script('mobile: stopRecordingScreen')
File.binwrite('recording.mp4', Base64.strict_decode64(video))
```

ApkSim uses W3C Execute Script with a flat options object and registers no
dedicated recording endpoints. The [Ruby example](../examples/recording.rb)
uses `mobile: startMediaProjectionRecording` and `mobile: stopMediaProjectionRecording`
on UiAutomator2 (Android 10+). MediaProjection uses `resolution` and
`maxDurationSec` and may include internal audio.

Start recording while the app is running. After `terminateApp`, call
`mobile: stopRecordingScreen` to retrieve the clip before deleting the
session. If you need another recording, activate the app first.
Use a JSON boolean for `forceRestart`. Setting it to true discards the
previous clip when restarting. Otherwise, a restart finishes the previous
upload or Base64 conversion before the new `timeLimit` begins. Nothing is
recorded during that interval.

Base64 delivery supports finalized MP4 files up to 64 MiB. For a larger
clip, retry `mobile: stopRecordingScreen` with `remotePath` or discard it with
`forceRestart` on the next start. Session deletion also discards the clip.

Uploads from either recording command require the server option
`--allow-insecure apksim:apksim_recording_upload`. Enable it only for trusted
clients because they choose the destination and request headers.

If an upload fails, retry delivery or omit `remotePath` for clips within
the Base64 limit. You can also recover a Base64 clip if the
replacement fails to start. A successful upload consumes the clip even
if startup then fails. Check the destination for the uploaded file.

If the encoder fails, the incomplete clip is discarded. You can start
again normally. During app termination or activation the driver only logs
the failure. Stopping afterward returns an empty string.

Headless ApkSim targets 2 fps. For smoother capture set `APKSIM_WINDOW=1`
in the example. See [platform requirements, limitations and timings](architecture.md#screen-recording-options).
