# Native compatibility and sustained workloads

[All guides](../README.md#documentation)

These checks use the official UiAutomator2 driver on a normal Android
Emulator and the ApkSim driver on separate simulator instances. Both use
Appium HTTP endpoints. The scripts change only the session capabilities.
For the shared Ruby smoke tests, see [test setup](testing.md).

## Reproduce

Use Node 24 and a local Appium server with the driver registered. Run
`npm install` and `npm run build` first. Set `APPIUM_URL` if the server is not
on the default loopback port. Use only disposable devices and test APKs.
The tests request clean app state. Use English, portrait, 1080 × 2400
at 420 dpi. For ApkSim, enable `apksim:apksim_launch` on a trusted local
server. Leave `ANDROID_SERIALS` unset so the driver manages each instance.

```sh
export APKSIM_APP=/absolute/path/to/compose-check-debug.apk
node test/bench/load.mjs 1 10000
node test/bench/load.mjs 1 2 30
for count in 1 2 4 8; do node test/bench/load.mjs "$count" 100 2; done

export CALENDAR=/absolute/path/to/calendar-25-foss-release.apk
export FILES=/absolute/path/to/file-manager-17-foss-release.apk
node test/bench/fossify.mjs 2
```

For UiAutomator2, start separate AVDs before running the client. Set
`ANDROID_SERIALS` to the comma-separated ADB serials, one per worker,
and reserve consecutive system ports starting at 8300. The first serial
is used for Fossify. Before the File Manager check, install the APK and
allow file access on that disposable emulator. Use its default icon alias.
The emulator needs at least two folders to test a scoped list lookup.

```sh
ANDROID_SERIALS=emulator-5560 node test/bench/fossify.mjs 2
ANDROID_SERIALS=emulator-5560 node test/bench/load.mjs 1 100
ANDROID_SERIALS=emulator-5560,emulator-5562 node test/bench/load.mjs 2 100
```

## Fossify

The [same checks](../test/bench/fossify.mjs) passed on both backends.

- Calendar exposed 42 date cells. Open the change-view dialog, find
  Monthly view by XPath, enable multi-window source, check the dialog,
  return and open Settings twice. Both drivers exposed the Settings
  toolbar action as a button. Runtime IDs such as `#0x2` on radio buttons
  have no resource name and are omitted.
- File Manager returned 12 visible names on the emulator and 11 on
  ApkSim under the RecyclerView. The devices had different storage
  contents. Both opened and dismissed the sort dialog. The row identity
  check also covers custom RecyclerView subclasses in a unit test.

A modal can hide the activity underneath from UiAutomator2 even with
multi-window source enabled. ApkSim still exposed the date grid. Scope
lookups to the dialog. The simulator reports implementation classes
for some custom views and omitted the selected radio button's checked
state. Prefer IDs or accessibility descriptions for these controls.
The driver cannot reliably reconstruct missing selection state from text.

## Sustained use

On the original build (e8a8e54), one ApkSim Compose session completed 10,000
iterations with 20,000 element searches, 10,000 text reads and 10,000
source checks in 72.1 s. The selected row changed every 100 iterations.
Thirty further create/use/delete cycles succeeded with a fresh Ready
state. The Appium process grew during the first run and stayed near
328 MiB RSS through recycling. No clean instance directories remained.
The updated build repeated the 10,000 loops in 63.9 s and left no
temporary instances after the parallel and sustained runs. Background
load differed between runs, so the timings do not establish a speedup.
This is a bounded stress test. It cannot prove absence of leaks.

Calendar exposed a different pattern. After 100 round trips between
the month and settings screens the peak sampled simulator RSS was
3.37 GiB. Appium stayed near 330 MiB. A control run using only the
ApkSim socket (`input tap`, `back` and `dump-views`) reached 1.63 GiB
after 40 round trips and five seconds idle. This reproduces growth
without Appium. It does not distinguish application allocations from
simulator retention. The simulator process exited on teardown.
Use separate managed sessions for long navigation batches and monitor
memory. An automatic restart would invalidate element IDs and app state.

## Parallel sessions

Windows 11 host, 12 logical processors and 16 GB RAM. Node 24 with a
single Appium server per backend. UiAutomator2 7.0.0 ran on Appium 3.4.2
and Android Emulator 36.4.10, API 35 Google APIs x86_64, two cores and
2048 MiB RAM per AVD. Idle timeout was zero. ApkSim ran on Appium 4.1.0
inside Ubuntu 24.04 on WSL 2 with about 7.5 GiB available to Linux and
the `phone-bars` profile. The Windows and Linux runs were separate.

[The client](../test/bench/load.mjs) concurrently creates sessions, checks
Ready and selects a row in each. Setup includes those steps and the
managed ApkSim launch. It excludes server startup and AVD boot. The AVDs
took 99 and 83 seconds to boot separately. Each worker then performs
100 sequential loops of ID lookup, text assertion, XPath lookup and XML
source assertion. All workers start the loop together. Aggregate rate
uses wall time until the slowest finishes. Changing one row at a time
and checking every session for cross-talk happens after timing.

Both attempts are shown because background work on newly started
emulators may have affected the timings. CPU and memory describe the second
attempt. CPU is process CPU seconds divided by wall seconds. RAM is
peak sampled summed working set on Windows or RSS on Linux during the
loop. Samples cover Appium plus QEMU on Windows and Appium plus its
simulator descendants on Linux, roughly every 500 and 100 ms respectively.
These approximate figures exclude the client, ADB server and WSL VM
overhead, and can double-count shared pages. The shortest runs have
few samples. These observations are not capacity guarantees.

| Backend | Sessions | Setup s (1 / 2) | Aggregate loops/s (1 / 2) | CPU cores (2) | RAM MiB (2) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Emulator + UiAutomator2 | 1 | 19.09 / 9.52 | 4.70 / 10.02 | 2.70 | 2,691 |
| Emulator + UiAutomator2 | 2 | 67.10 / 19.84 | 3.18 / 12.69 | 3.55 | 5,347 |
| ApkSim | 1 | 3.85 / 2.18 | 89.77 / 102.53 | 1.22 | 597 |
| ApkSim | 2 | 2.56 / 2.42 | 168.08 / 186.87 | 2.21 | 1,075 |
| ApkSim | 4 | 3.40 / 4.09 | 181.31 / 255.33 | 3.29 | 2,051 |
| ApkSim | 8 | 5.36 / 5.61 | 273.48 / 267.82 | 4.46 | 3,987 |

Both attempts at each concurrency passed the state checks. Two earlier
emulator setup attempts encountered ADB offline or missing-device errors.
Those sessions did not enter the timed loop. We checked the serial and
retried with the app preinstalled. The two successful AVD runs per size
were measured in the order 1, 2, 2, 1. The two ApkSim runs per size
used increasing concurrency. With only about 1.6 GiB free while the
second AVD was starting, we did not run four or eight AVDs.

For this small Compose screen, four ApkSim sessions are a useful starting
point. Eight delivered the highest aggregate rate in both trials but
nearly doubled memory use over four. The gain was 51% on the first
attempt and 5% on the second. Repeat on the intended host with the actual
app before choosing a worker count. Calendar's memory profile shows why
a Compose-only limit can be misleading.
