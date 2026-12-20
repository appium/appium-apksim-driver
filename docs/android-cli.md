# Choosing a hierarchy for an Android agent

[All guides](../README.md#documentation)

Use the current Appium session's source when a session exists. For a small
model input, parse it locally and send selected fields. Use Android CLI
layout on a separate emulator or in a separate diagnostic phase. See
[session coexistence](#session-coexistence) before switching tools.

## Same Compose fixture, three paths

The [fixture](../test/fixtures/compose) exposes Compose test tags as
resource IDs. We used a 1080 × 2400 display at 420 dpi. The Windows x64
runs used one API 35 Google APIs emulator, Android CLI 1.1.17205650 and
the official UiAutomator2 7.0.0 driver on Appium 3.4.2. The ApkSim driver
ran on Appium 4.1.0 in Ubuntu under WSL 2 using the same APK and the CLI's
API 37 simulator. The different runtimes matter. This is a comparison of
client workflows, separate from the [server adapter benchmarks](comparisons.md).

| Path | Hierarchy (ms) | Screenshot (ms) | Hierarchy tokens | ID summary tokens |
| --- | ---: | ---: | ---: | ---: |
| UiAutomator2 default | 42.11 | 242.41 | 3,329 | 263 |
| UiAutomator2 idle timeout 0 | 36.30 | 244.41 | 3,329 | 263 |
| Android CLI layout | 1,911.54 | 1,940.84 | 918 | 308 |
| CLI layout `--flat` | 1,574.04 | — | 914 | 308 |
| CLI layout `--full` | 1,616.59 | — | 2,177 | 781 |
| CLI layout `--flat --full` | 1,590.16 | — | 2,060 | 781 |
| CLI layout `--flat --no-idle` | 1,807.32 | — | 914 | 308 |
| ApkSim driver | 6.14 | 107.48 | 1,774 | 223 |

Medians of six sequential samples after one warm-up per operation, rotating
operation order. Appium used an open HTTP session, GET source and screenshot,
and decoded the Base64 result. CLI timings include launching a new Windows
process per request, parsing layout JSON or writing and reading a PNG with
`android screen capture`. The CLI helper was already installed. The flags
apply only to layout. Startup and file I/O limit what the timing differences
say about Android itself. Small differences between CLI modes varied across runs.

## Finding an element

All three paths found the same 11 tags from `status`, `editor`, `submit`,
`list` and `row0` through `row6`. All entered `日本語`, verified
`Sent: 日本語` after tapping Submit, and revealed `row9` after a swipe.
ApkSim could return the old value immediately after input. Poll the field
for the expected text before continuing. Do not resend the input. For the CLI swipe we reset
the fixture to dismiss the keyboard, swiped up from `id=list` with
`--distance=0.4` and checked the visible tags. The Appium tests used
a 450 ms W3C swipe from (500, 1400) to (500, 600). These are functional
checks, not timings for identical gestures.

- UiAutomator2 and ApkSim used literal IDs, accessibility ID `Send` and
  W3C pointer actions. Set `disableIdLocatorAutocompletion` on UiAutomator2
  for bare tags. Both support XPath relationships. UiAutomator2 also
  offers Android-specific locators outside the shared test.
- The CLI accepted `id=editor`, `id=submit` and `id=list`.
  [CLI selectors](https://developer.android.com/tools/agents/android-cli/commands/input_tap)
  support attributes, state and regular expressions. The tested CLI uses
  case-insensitive substring matches by default. Use `'id=/^editor$/'`
  for an anchored match. Preserve the nested JSON or XML for ancestry.

### Model input

We counted the last saved hierarchy with `o200k_base`, excluding transport
wrappers, progress messages, screenshots, prompts and model outputs.
These are input estimates for one observation, not total agent usage.
CLI [layout](https://developer.android.com/tools/agents/android-cli/commands/layout)
returned an array of windows with a `content` array per window. Flattening
saved only four tokens here. Default and flat each exposed 17 nodes,
while full included 49, including system UI. The XML had 20 UiAutomator2
nodes and 18 ApkSim nodes, excluding the hierarchy wrapper.

The ID summary keeps every node with a nonempty resource ID as
`[id, text, contentDescription, bounds]` in compact JSON. Restricting that
summary to the 11 known tags gave **205 tokens** for every format. This
requires prior knowledge and omits untagged controls. Keep the original
locally for ambiguous matches, missing labels, state or hierarchy questions.
Redact sensitive text before sharing any summary.

For locator triage, start with `[id, text, contentDescription]`. In a
follow-up using [phone-bars](compatibility.md#compose-page-source), all
ID-bearing nodes cost **107 tokens** for each driver (263 with bounds),
and **150** for CLI flat (308 with bounds). The 11 fixture tags alone
cost 85 across all three. The updated ApkSim XML cost 1,890 tokens with
system bars, down from 1,965 on the same dump before omitting absent
attributes. The table above used the original default profile.

For geometry, use nested CLI output. On this screen the bottom of row6
was 1670 in CLI even though its scrollable parent ended at 1649.
Intersecting with the parent matched both drivers at
`[42,1502][1038,1649]`. Flat output loses that relationship. Never infer
a fixed pixel correction from this example.

Run from the repository root after `npm install`. Supply the unformatted
WebDriver source string or CLI JSON files from a trusted test fixture.

```sh
npm install --prefix test/bench --no-save --package-lock=false --legacy-peer-deps --ignore-scripts js-tiktoken@1.0.21
node test/bench/agent-input.mjs ua2.xml apksim.xml layout.json flat.json full.json
```

To capture the CLI variants on an idle emulator with the fixture open,
set `SERIAL` and point `OUT` to a private directory outside the repository.

```sh
android layout --device "$SERIAL" --output "$OUT/layout.json"
android layout --device "$SERIAL" --flat --output "$OUT/flat.json"
android layout --device "$SERIAL" --full --output "$OUT/full.json"
android screen capture --device "$SERIAL" --output "$OUT/screen.png"
```

## Session coexistence

On the dedicated API 35 emulator, we tried the default UiAutomator2
configuration and then `appium:disableSuppressAccessibilityService=true`.
The Appium log confirmed the instrumentation argument
`DISABLE_SUPPRESS_ACCESSIBILITY_SERVICES=true`. This
[capability](https://appium.github.io/appium-uiautomator2-driver/latest/reference/capabilities/#disablesuppressaccessibilityservice)
allows ordinary accessibility services to remain active.
[Android 15 checks for an existing UiAutomation registration](https://github.com/aosp-mirror/platform_frameworks_base/blob/android-15.0.0_r1/services/accessibility/java/com/android/server/accessibility/UiAutomationManager.java#L108-L112)
separately from [service suppression](https://github.com/aosp-mirror/platform_frameworks_base/blob/android-15.0.0_r1/services/accessibility/java/com/android/server/accessibility/UiAutomationManager.java#L173-L177).

| Order on the same emulator | Default | Suppression disabled |
| --- | --- | --- |
| UiAutomator2, then CLI screen capture | PNG returned | PNG returned |
| UiAutomator2, then CLI layout (flat or full) | CLI read error | CLI read error |
| UiAutomator2, then CLI text input | Already registered | UiAutomation connection error |
| CLI layout first, then UiAutomator2 session creation | UiAutomation not connected | Cannot disconnect while connecting |

After CLI failures we used the same Appium session to read the source,
find the editor, read a previously acquired element, click and take a
screenshot. All succeeded. Even `layout --flat --no-idle` failed during
the default session. Ending the Appium session alone did not consistently
restore a CLI helper that had already failed.

### Triage

1. Check the device serial, active window and package. A system dialog
   can hide the app even when its activity is resumed.
2. During a live session use Appium source and screenshot. If another
   tool fails, check the same session ID with a read-only lookup before
   restarting anything. Avoid replaying input.
3. If startup reports `UiAutomation not connected`, inspect
   `adb -s "$SERIAL" shell dumpsys activity` locally for active instrumentation.
   An installed package alone does not prove it is running.
4. Prefer a different emulator. On our disposable emulator, after ending
   the CLI diagnostic, stopping only its confirmed helper with
   `adb -s "$SERIAL" shell am force-stop com.android.cli.interact.instrumentation`
   allowed a fresh UiAutomator2 session and editor lookup. Do this only
   for your own idle helper. Do not interrupt another test or a shared device.
