# UiAutomator2 compatibility

[All guides](../README.md#documentation)

Can the same test run with only a capabilities change? **Yes for the native
flows below marked Matched.** A test that needs an Android system service,
a UiSelector expression or a background app state needs separate handling.

[Architecture](architecture.md) · [Benchmark comparisons](comparisons.md) · [Shared tests](testing.md#run-the-same-ruby-test-on-both-drivers)

## Switching drivers

Keep your test body and WebDriver client unchanged. Select one set of
capabilities at session creation. These examples assume the fixture APK is
accessible on each server and managed launch is enabled for ApkSim.

**UiAutomator2**

```json
{
  "platformName": "Android",
  "appium:automationName": "UiAutomator2",
  "appium:udid": "emulator-5582",
  "appium:app": "/path/to/compose-check-debug.apk",
  "appium:noReset": false,
  "appium:settings[disableIdLocatorAutocompletion]": true
}
```

**ApkSim**

```json
{
  "platformName": "Android",
  "appium:automationName": "ApkSim",
  "appium:apksimInstance": "compat",
  "appium:app": "/path/to/compose-check-debug.apk",
  "appium:noReset": false
}
```

Use literal Compose tags and fully qualified resource IDs on both. Set
`disableIdLocatorAutocompletion` only on UA2. For a physical Android device,
replace the UA2 serial with its ADB serial. The comparisons here used an emulator.

## Reading the tables

- **Matched** means the same assertions passed on both drivers for the stated case.
- **Partial** means the operation has a known difference or supports a subset.
- **Implemented** means the driver has this feature. The shared tests do not establish parity.
- **Unsupported** means this driver lacks the feature.

The shared tests used UiAutomator2 Driver 7.0.0 on Appium 3.4.2 with ADB
and Android Emulator API 35, and ApkSim Driver on Appium 4.1.0 with Android
CLI 1.1.17205650, API 37 and WSL 2. These are functional checks. The
[XPath benchmarks](comparisons.md) used a separate UIA2 server adapter on ApkSim.

## Launch and lifecycle

| UA2 capability or command | ApkSim | What to expect |
| --- | --- | --- |
| `app`, `appPackage`, `appActivity` | Matched | The fixture opened its non-launcher `.LifecycleActivity` with all three supplied. Use a local standalone APK. |
| `appWaitPackage`, `appWaitActivity`, `appWaitDuration` | Matched | The package and `.Missing,*.LifecycleActivity` matched within 10 seconds. ApkSim starts this wait after simulator startup. |
| `autoLaunch: false` | Matched | With `appPackage`, the package was installed in state 1. Activation opened its launcher in state 4. [Initial activity waits](native.md#managed-session-capabilities) apply only to automatic launch. |
| `noReset: true` | Matched | The saved counter survived across sessions. Managed ApkSim closes the process on session deletion. |
| Omitted `noReset`, `forceAppLaunch`, `shouldTerminateApp` | Partial | ApkSim preserves the named instance by default and owns its managed process. Set `noReset` explicitly. The lifecycle test sets the two process flags only on UA2. |
| `noReset: false`, `fullReset: true` | Partial | Both opened with a zero counter. ApkSim discards a temporary instance. Existing data can reappear in a later named session. Full reset requires an APK. |
| `isAppInstalled`, `terminateApp`, `activateApp` | Matched | In managed mode the fixture stayed installed. Termination returned true then false. Activation opened `.MainActivity`. |
| `queryAppState` | Partial | Managed native sessions report 0 for absent, 1 for stopped and 4 for a reachable session app. No background states 2 or 3. |
| `currentActivity`, `currentPackage` | Matched | The fixture returned `.MainActivity` and `dev.example.simcheck`. ApkSim derives these from the focused window. |

## Native UI

| UA2 feature | ApkSim | Guidance for shared tests |
| --- | --- | --- |
| ID and accessibility ID | Matched | Bare Compose IDs such as `editor` and accessibility label `Send` worked. The app must expose Compose tags as resource IDs. |
| Class name, child lookup and implicit waits | Implemented | Use relative XPath inside an element. Prefer stable IDs when Compose classes differ. |
| Page source and XPath | Partial | The hierarchy comes from simulator views. Classes, inferred attributes, clipping and XPath functions can differ. Avoid absolute paths and window IDs. See [source details](native.md#page-source-compatibility). |
| `getAttribute` | Matched | The fixture checks text, name, class aliases, resource IDs, descriptions, package, selected flags and unknown attribute errors. WebDriver aliases do not become XML attributes. |
| Send keys and clear | Matched | `Hello 日本語` round-tripped and cleared in Compose. Native input translates [supported keys](native.md#actions). WebView accepts literal text only. Masked or selected text can behave differently. |
| Click, element text and rectangle | Matched | The counter changed after a click. The list rectangle supplied gesture coordinates. Screen offsets can differ. |
| W3C single-touch swipes | Matched | Relative moves, a two-step swipe and a pause revealed row 9 and restored row 0. |
| Pinch gestures | Partial | `mobile: pinchOpenGesture`, `mobile: pinchCloseGesture` and [symmetric horizontal W3C pinches](#pinch-gestures) in `NATIVE_APP`. |
| Other W3C actions | Partial | One touch or keyboard source in `NATIVE_APP`. WebView actions, modifier chords and held keys across commands are unsupported. See [action limits](native.md#actions). |
| Screen recording | Partial | ApkSim uses `mobile: startRecordingScreen` and `mobile: stopRecordingScreen`. The [Ruby example](../examples/recording.rb) uses `mobile: startMediaProjectionRecording` and `mobile: stopMediaProjectionRecording` on UA2 (API 29+). Both return Base64 MP4. See [capture modes and option limits](architecture.md#screen-recording-options). |
| Full and element screenshots | Implemented | The driver returns a PNG or crops the current screenshot. Pixel equivalence depends on rendering and device profile. |
| Orientation, window size, keyboard, alerts and logcat | Partial | Profile limits apply. Keyboard visibility reflects the IME request. Alert handling uses framework IDs. Logcat reads at most 500 lines per request. |
| Settings | Partial | `enableMultiWindows` controls native window inclusion. Do not assume UA2-specific idle or XPath settings apply. |
| Native `mobile: getCurrentActivity` and `mobile: getCurrentPackage` | Matched | The [Ruby test](../examples/compose.rb) uses both through `appium_lib_core`. The space after the prefix is optional. |
| `-android …` locators, including `-android uiautomator` | Unsupported by design | Use [portable native locators](design-principles.md#keep-locators-portable) across drivers. |
| App and keyboard `mobile:` commands | Partial | [The shared Ruby test](../examples/compose.rb) checks installation, foreground and stopped states, relaunch and keyboard dismissal. ApkSim tries Escape, then [Tab, which may move focus or trigger validation](native.md#device-commands). It ignores the termination timeout. |
| Other `mobile:` commands | Unsupported | Prefer WebDriver commands and W3C actions for shared tests. |
| WebView contexts | Partial | A helper in the app or a signed runner is required. The runner has no native context. See [WebView setup](webview.md). |

## Recheck compatibility

Run [native-compat.mjs](../test/bench/native-compat.mjs) and
[lifecycle.mjs](../test/bench/lifecycle.mjs) against both servers using the
[fixture instructions](testing.md#sharing-a-native-test-with-uiautomator2).
The lifecycle test needs a fresh instance and a disposable emulator. It
clears and uninstalls the fixture on UA2. Use the same assertions for both
backends and record any capability differences when adding a Matched row.

## Compose Page Source

Use `appium:apksimProfile=phone-bars` for the shared Compose example.
The packaged 1080 × 2400, 420 dpi profile enables system bars at layout time.
The 24 dp status bar accounts for the 63 px shift on this fixture. The default
profile is unchanged. Other devices, navigation modes and edge-to-edge apps
can have different insets. Use element bounds instead of fixed offsets.

[CI](../test/ci/compare-source.mjs) compares fresh UiAutomator2 XML with
ApkSim on Linux, macOS and WSL 2 before the first gesture. It checks display
geometry, all 11 tags in order, nearest tagged parents, classes and attributes,
including the visible bounds of partially clipped row6. System decorations,
anonymous wrappers and explicitly listed UA2-only metadata are outside this
contract. Missing IDs and descriptions are omitted so XPath presence tests
work. Empty text is preserved. The WebDriver attribute endpoint still returns
the string "null" for missing IDs and descriptions.

### Optional native attributes

When `dump-views` provides the values, page source and XPath expose
`a11y-focused` and `a11y-important` alongside the existing
`accessibility-focused` and `important-for-accessibility` names.
`getAttribute` also accepts `accessibilityFocused`, `importantForAccessibility`,
`inputType`, `contentInvalid` and `errorText` for `a11y-focused`,
`a11y-important`, `input-type`, `content-invalid` and `error`, respectively.
Missing values are omitted from XML and return the string `"null"` from
`getAttribute`.

## Pinch gestures

ApkSim exposes `input pinch CX CY R1 R2 MS`. It controls the distance of two
fingers from a fixed center on a horizontal line. The [Compose test](../examples/compose.rb)
checks the change in distance reported by Android touch events on both drivers.
Exact paths and app-specific zoom factors may differ from UiAutomator2.

ApkSim rejects W3C sequences that require independent pointers, including
rotation, vertical or diagonal pinches, parallel swipes, asymmetric motion,
different move durations, holds during the pinch and three or more fingers.
Use UiAutomator2 for those tests. See the [supported sequence](native.md#actions).
