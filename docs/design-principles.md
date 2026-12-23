# Design principles

[All guides](../README.md#documentation)

## Keep the same test across drivers

For workflows shared with UiAutomator2 (UA2), aim to switch drivers by
changing only the session capabilities. Keep locators, commands and assertions
in the test body identical. The [Ruby Compose test](../examples/compose.rb)
and [Ruby WebView test](../examples/webview.rb) exercise this contract.
Record differences in the [compatibility table](compatibility.md).

### Keep locators portable

**Do not add driver-specific locator strategies.** This rules out every
`-android …` strategy, including `-android uiautomator`, as well as custom
ApkSim locators. A test that depends on a driver-specific selector would
need changes throughout the test suite when switching drivers.

Use `id`, `accessibility id`, `class name` or `xpath` for native elements.
For Compose, expose test tags as resource IDs. Match IDs literally so that
`editor` and `com.example:id/editor` can identify different elements on the
same screen. Set `disableIdLocatorAutocompletion` on UA2 only. ApkSim always
uses exact matching. [See the capability examples](compatibility.md#switching-drivers).

### Keep the command surface small

Prefer W3C WebDriver commands and actions. Add a setting or a `mobile:`
command only for a concrete use case. For example, shared clients query
the foreground app through `mobile: getCurrentPackage` and
`mobile: getCurrentActivity`. Avoid adding parallel HTTP routes for them.

## Treat the WebView bridge as temporary

The Java bridge provides experimental WebView support while we wait for
ChromeDriver to support ApkSim. Prefer ChromeDriver once it can discover
ApkSim WebViews and run the shared WebView test. See the
[connection tests and migration criteria](architecture.md#why-the-driver-uses-a-java-bridge).

## Stabilize existing workflows before adding BiDi

Prioritize reliable sessions and consistent behavior for existing WebDriver
commands. Defer design and implementation of WebDriver BiDi features,
including video streaming, until ApkSim itself reaches the release candidate
(RC) stage or is otherwise close to a stable release. At that point, evaluate
which BiDi features would benefit users.

## Preserve correctness when optimizing lookups

Read a fresh view dump on every native lookup. A tap or scroll can change
the screen between two consecutive requests, even within a short cache
lifetime. Reuse the parsed tree only when the dump is byte-identical.
Recheck element identity and bounds before acting on a saved reference.

- Keep XPath functions such as `matches()` and `ends-with()` available through
  `fontoxpath`. Bypass DOM construction for exact attribute matches only
  when the result agrees with the XML representation.
- Reuse only the last stable document-wide XPath result. Reevaluate scoped
  and time-dependent expressions. See [lookup and click](architecture.md#from-lookup-to-click).
- Between implicit-wait attempts, sleep for 100 ms or the remaining wait
  budget, whichever is shorter. The 500 ms interval in Appium 4.1.0's BaseDriver helper can delay
  detection of an element that appears just after a lookup.

## Protect app state and report failures

Use the simulator's control socket for native operations. This lets tests
run without ADB or an instrumentation server. The optional WebView runner
uses instrumentation for a separate purpose, [attaching the Java helper](architecture.md#webview).

Keep process ownership separate from data lifetime. Leave caller-started
processes running. For clean launches, use a temporary instance because
resetting the named instance could erase unrelated apps and their data.
[Session ownership](architecture.md#session-ownership) describes each mode.

Reject unsupported actions explicitly and validate a sequence before
sending input. If a command may already have changed the app, never replay
it automatically. A lost reply to a tap does not mean the tap failed.
Use WebDriver errors that clients can distinguish and retain the underlying
ApkSim error for diagnosis.

## Measure compatibility and performance separately

Use the official UA2 driver on Android Emulator for compatibility checks.
For [operation benchmarks](comparisons.md), run both backends on ApkSim
and identify the UA2 server adapter and idle settings. These measurements
exclude ADB forwarding and session startup. Report first lookups and repeated
lookups separately when evaluating cache changes.
