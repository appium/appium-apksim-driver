# Performance comparisons on ApkSim

[All guides](../README.md#documentation)

For the official driver, [compare UiAutomator2, Android CLI and ApkSim](android-cli.md)
on latency, model input size and session coexistence.

The [shared Ruby test](testing.md#run-the-same-ruby-test-on-both-drivers)
checks compatibility with the official UiAutomator2 driver on Android Emulator.
The File Manager comparison runs both backends **on ApkSim**. A local adapter talks
directly to UiAutomator2 Server 9.11.1 with `waitForIdleTimeout=0`.
Timings exclude ADB forwarding and session startup.

For [recording overhead](architecture.md#recording-cost) or [parallel sessions](workloads.md#parallel-sessions), see the separate runs with the official driver on an emulator.

Unless otherwise stated, the historical runs used Ubuntu 24.04 x64 under WSL 2.
When checking for regressions, match the host, display profile and idle
timeout. Keep results from the Android Emulator and the on-simulator
adapter separate.

## Native command latency

Native sessions start an XPath child process in the background. A tag name
or a simple attribute comparison can use the view tree immediately. General
expressions such as `matches()` can wait for the child on their first use.
The driver still reads the current view dump on every lookup.

### Warm HTTP requests on Linux

The [paired CI run for #60](https://github.com/appium/appium-apksim-driver/actions/runs/51013825141)
compared `741cbe1` with the build merged as `a99d3f2`. Each build handled
100 warm HTTP requests per command on the same Compose screen on Linux x64.
Four rounds alternated build order. All times are in milliseconds. See
[how to run paired benchmarks](../test/bench/README.md#compare-two-builds).

| Command | Previous p50 | Merged p50 | Previous p95 | Merged p95 |
| --- | ---: | ---: | ---: | ---: |
| Page source | 1.31 | 1.38 | 1.66 | 2.10 |
| ID | 1.49 | 1.46 | 1.93 | 1.90 |
| Accessibility ID | 1.54 | 1.51 | 2.23 | 2.05 |
| XPath by ID | 1.49 | 1.51 | 1.86 | 1.88 |
| Compound XPath | 1.50 | 1.48 | 1.86 | 2.09 |
| Element text | 1.28 | 1.30 | 1.58 | 1.60 |

Both [CI XPath selectors](../test/bench/lookup.mjs) use literal attribute
comparisons. The compound query checks the editor's ID and enabled state.
Both use the direct path in the merged build. The 0.02 ms median differences
in either direction are too small to establish a speed change from one run.

### First XPath lookup on Windows

A separate Windows run used Node.js 24.24.0 and `a99d3f2`. Each cell shows
median `findElOrEls` time in milliseconds across 15 fresh sessions after one
warm-up session. A simulated dump returned a `Panel` with 700 enabled `Text`
children labelled `Row 0` through `Row 699`, with IDs `row0` through `row699`.
Each query matched one element. Times exclude HTTP, simulator I/O, session
creation and the indicated delay.

| XPath | First call immediately | First call after 250 ms | Repeat after that call |
| --- | ---: | ---: | ---: |
| `//Panel` | 0.68 | 1.13 | 0.01 |
| `//Text[matches(@text,"^Row (3\|three)$")]` | 216.86 | 49.28 | 0.02 |
| `//Text[@resource-id="row3" and not(@enabled="false" or string(@text)="")]` | 180.64 | 38.42 | 0.02 |

The 250 ms delay starts after session creation and gives the child time
to initialize. A fixed wait increases total elapsed time. The repeat used the same
selector and byte-identical dump, so it could reuse the previous result.
A changed dump requires a new tree and, for general XPath, a transfer to the
child. Scoped searches always run again. See [native XPath behavior](native.md#page-source-compatibility).

## Repeated File Manager lookups

The same exact-text XPath selected `TestFolder002` on an unchanged screen.
Each number is the median of five blocks of 20 requests after one warm-up
block, in milliseconds per request.

| Display | Visible item names | ApkSim driver | UIA2 server |
| --- | ---: | ---: | ---: |
| 1080 × 2400 | 13 | 7.77 | 17.61 |
| 720 × 8000 | 131 | 29.37 | 97.06 |

The tall profile produced 700 views in ApkSim and 698 in UIA2 with the
same ordered item labels. Repeated queries can reuse XPath results.
These measurements do not predict first lookup or scrolling latency.

Measured with driver revision `a8f8505`, Appium 4.1.0, Android CLI 1.1.17205650
and Fossify File Manager 1.6.5 on WSL 2. [Run the benchmarks](../test/bench/README.md#fossify-xpath-benchmarks)
to measure a different build.

## Screenshot and XPath costs within the ApkSim driver

These measurements compare two builds of the ApkSim driver on the same
running app. The baseline is `d039120`. The optimized build is `2c31ef3`.
These runs predate XPath isolation and the switch to `sharp` for partial crops.
The host used WSL 2, Node.js 24.15.0 and Android CLI 1.1.17205650 in
headless mode. Compose had 18 visible views. Fossify File Manager had
109 at 1080 × 2400 and 700 at 720 × 8000.

### Screenshot latency

Each cell shows **before → after** in milliseconds. Each pair alternated
the order of the two builds. We discarded two warm-up pairs and took the
median of eight pairs. Times include the live control socket request and
Base64 encoding. Element requests also include a fresh bounds lookup.
They exclude WebDriver HTTP transport and client decoding.

| Screen | Full screenshot | Element covering the frame | Single row label |
| --- | ---: | ---: | ---: |
| Compose | 101.59 → 100.50 | 273.74 → 103.33 | 152.84 → 145.94 |
| File Manager | 108.06 → 106.33 | 298.46 → 113.45 | 162.19 → 162.66 |
| File Manager (700 views) | 239.14 → 237.62 | 694.43 → 267.71 | 389.03 → 386.51 |

A full screenshot already returns the simulator's PNG directly. In a
separate probe, the first bytes arrived after 98, 105 and 234 ms respectively.
Receiving the rest and converting to Base64 together took about 1 ms or less.
Changing the host encoder cannot speed up that wait.

For an element covering the frame, matching its bounds against the captured
PNG's dimensions avoids decoding and re-encoding the image. Partial crops
still decode the full frame. A fixed PNG filter and zlib's default strategy
reduce encoding work on large crops. With saved frames, cropping the top
half of the tall display took 257 → 159 ms including decode and Base64.
Small labels benefit less. Compression ratios depend on image content.

We compared decoded RGBA pixels with the corresponding region of each
capture. Separate live frames can differ even when the view tree is stable.

### XPath latency

The same alternating design used two warm-up pairs and 24 measured pairs.
Times include a live view dump. The first lookup cleared the previous dump
before each request to force a fresh tree. The scoped lookup searched
repeatedly from the same root element on a stationary screen.

| Screen | First tag and attribute match (ms) | Repeated scoped lookup (ms) |
| --- | ---: | ---: |
| Compose | 2.81 → 2.14 | 2.29 → 2.19 |
| File Manager | 8.45 → 7.16 | 7.73 → 7.07 |
| File Manager (700 views) | 37.48 → 29.46 | 31.30 → 28.79 |

The selectors matched `Row 3` or `TestFolder002` by tag and text, for
example `//android.widget.TextView[@text="Row 3"]`. The scoped version used
`.//`. Both builds returned the expected element.

Replaying the 700-view dump without socket I/O isolated the driver costs.
Building the tree and finding a tag with an exact text predicate took
4.35 → 0.20 ms because the lookup skipped DOM construction. Repeated
scoped `contains()` queries took 4.84 → 2.25 ms by retaining only the last
parent's isolated DOM. The expression still runs on every scoped lookup.

Both builds used FontoXPath in the driver process. In 120 fresh-DOM trials
per expression on the tall dump, median times changed by at most 1.6%
for compound conditions, `contains()`, `matches()` and positional queries.
Run `node test/bench/tree-cost.mjs` after building to compare fresh trees,
reused inputs and repeated lookups on synthetic trees.

## Page Source compatibility check

Compared `4aa453d` and `732af92` using [paired HTTP requests](../test/bench/paired.mjs)
on WSL 2. Both drivers attached to the same running Compose app on the
default profile. Each of three runs alternated the order for 12 measured
rounds after warm-up. Values are medians across 36 batches of 100 requests.
This isolates the XML change from the extra system views in `phone-bars`.

| Operation | Before (ms) | After (ms) |
| --- | ---: | ---: |
| Source | 157.98 | 157.61 |
| ID | 171.68 | 171.02 |
| Accessibility ID | 174.71 | 171.61 |
| XPath by ID | 171.56 | 169.69 |
| Compound XPath | 173.56 | 172.91 |
| Element text | 154.11 | 153.34 |

Individual runs varied in both directions. The small median differences
do not establish a speedup. On a saved 700-node File Manager tree,
serialization fell from 297,200 to 285,946 characters and from 3.25 to
3.11 ms per call (median of 30 alternating batches of 25). A slower
`contains()` result on a reused tree did not repeat over 150 alternating
samples (2.46 vs 2.43 ms). These replay times exclude socket and HTTP I/O.

## Control socket reuse

Baseline `3f2b8d2` opened a connection per command. The new
[transport](architecture.md#native-commands) keeps a connection for up
to 10 ms of idle time and yields after 40 ms of continuous use, between
commands. This trades some external command latency for faster repeated
lookups. A long command such as a screenshot can still hold the socket
until its response arrives.

### Repeated requests

The [paired HTTP client](../test/bench/paired.mjs) alternated the old and
new driver against one running Compose instance on WSL 2 with Node 24,
Appium 4.1.0 and Android CLI 1.1.17205650. Each of three runs had a warm-up
and 12 measured rounds. Values are medians over 36 batches of 100 requests
with live server logs. Faster rounds compare the two builds within a round.
The last column repeats the comparison with verbose logs written to a
Windows-mounted file from Linux. That extra I/O increases absolute times
and can mask the benefit of reuse.

| Operation | Before ms | After ms | Change | Faster rounds | Change with file logging |
| --- | ---: | ---: | ---: | ---: | ---: |
| Page source | 167.47 | 154.67 | -7.6% | 32/36 | -3.0% |
| ID | 182.08 | 171.86 | -5.6% | 30/36 | -3.1% |
| Accessibility ID | 184.02 | 171.11 | -7.0% | 32/36 | -4.0% |
| XPath by ID | 184.42 | 168.98 | -8.4% | 33/36 | -2.5% |
| Compound XPath | 182.79 | 173.64 | -5.0% | 31/36 | -4.3% |
| Element text | 163.13 | 151.24 | -7.3% | 32/36 | -3.4% |

These are lookup and source timings on a small unchanged UI. Reuse does
not skip a hierarchy read. Direct socket experiments before adding idle
and age limits showed a median 0.44 to 0.27 ms for ping, 1.07 to 0.94 ms
for dump-views, and 100.20 to 100.44 ms for screenshots. PNG generation
dominates capture time.

### Sharing with external tools

A separate client connected to the same running Compose instance.
The direct ping uses a one-shot socket. The CLI test times the whole
`android --no-metrics apksim -- ctl INSTANCE ping` process. The busy test
continuously requested `dump-views` and varied the peer arrival time.
The idle test started its peer immediately after one dump.

| External request | Samples per build | Median before ms | Median after ms | Max after ms |
| --- | ---: | ---: | ---: | ---: |
| Direct ping just after a dump | 15 | 1.1 | 11.7 | 12.7 |
| Direct ping while polling | 15 | 0.6 | 21.8 | 40.6 |
| CLI ping while polling | 6 | 577.1 | 588.7 | 630.5 |

All pings succeeded, including a final ping after closing the client.
An earlier 25 ms idle / 100 ms age trial made a busy peer wait up to
96.6 ms. This led to the shorter release intervals. CLI startup varied
by more than the median difference. Do not treat these observations as
latency guarantees.

To repeat, build both revisions and use [the paired benchmark](../test/bench/README.md#compare-two-builds).
For the external probe, use a dedicated running ApkSim instance without
another active client, and set `ANDROID_CLI` to the Android CLI executable.

```sh
node test/bench/socket-sharing.mjs INSTANCE /absolute/path/to/previous/build/lib/socket.js
```
