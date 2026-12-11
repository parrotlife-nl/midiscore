# Miditiming — Proposal

Dec 11, 2026 · @Joris · Draft

*A browser tool that measures how tight your MIDI setup really is: clock stability, how well devices follow a clock, round-trip latency, and drift between devices, each with a clear verdict and the numbers behind it. The Clock & latency lab of Miditools, built on the same core as Score, Analyzer and Practice.*

## 1. Summary

Miditiming (the Clock & latency lab of Miditools) runs short, repeatable tests on your MIDI gear and cabling. It listens to a device's clock, sends clock to a device and listens to what comes back, pings notes through a loopback, and compares two devices playing on the same clock. Each test ends in a **report card**: a verdict (*tight / acceptable / loose*), three or four key numbers, one chart, and the measurement precision of the browser it ran in.

Results are kept per **setup** (a named combination of ports, cables, interface, hub), so you can answer practical questions: does the USB hub add jitter, is the Deluge a better master clock than the computer, does the TR-8S lag behind the TB-3, is DIN tighter than USB for this device.

Every result says how precise the measurement itself was. When the browser's timestamps are too coarse to tell *tight* from *acceptable*, the lab says so instead of guessing.

It reuses `core`'s capture, timing statistics, verdict scale, device library and storage, moves the clock statistics from the Analyzer into `core`, and adds test runners, the self-test, reports and compare. Everything ships in **one release**.

## 2. Goals and non-goals

**Goals**

- Answer "how tight is my setup?" with a verdict a musician understands and numbers an engineer trusts.
- Make tests repeatable and comparable: same test, same duration, same statistics, another cable or hub.
- Be honest about the measurement: precision shown with every result, "can't tell" when the browser is too coarse.
- Guide the wiring: each test shows what to connect where, and device hints for setting the device up.
- Run entirely in the browser: no backend, no account.

**Non-goals**

- No audio measurement in v1 (MIDI-to-sound latency, audio round trip); MIDI only. See §19.
- No clock generation as a product: Miditiming sends clock only to run its tests, it is not a master clock for a studio.
- No automatic compensation; the lab suggests settings (e.g. "delay the TR-8S track by −4 ms"), the user applies them.
- No conformance testing (SysEx, MPE, Song Position Pointer edge cases).
- No special handling for Bluetooth or network MIDI: any port the OS shows can be tested like any other.
- No shared online results database (would need a server); results travel as exported files.
- No mobile support: browser MIDI access is missing on iOS.

## 3. Users and setting

- **Hardware musicians** with a master clock (a groovebox, a DAW or a clock box) feeding drum machines and synths, who hear flams or sloppy sync and want to know where it comes from.
- **Setup tinkerers** comparing interfaces, hubs, cables, DIN vs USB, or one master clock against another.

Typical setting: a Deluge as the brain sending clock to a TR-8S and TB-3, a USB hub, one USB-MIDI interface with DIN ports, a few spare MIDI cables. A session is 5–30 minutes: a few tests, a change in the setup, the same tests again, compare.

## 4. Place in Miditools: shared core

Miditiming is the fifth app in the Miditools repository (`parrotlife-nl/miditools`):

```
packages/core/     capture, raw recording, timing & tempo, MIDI file import/export,
                   channel settings & naming, device library, playback, storage,
                   timing statistics, verdict scale, design tokens
                   + moved here for Miditiming: clock statistics (interval and
                     phase jitter, tempo fit, dropped pulses), scheduled MIDI output
apps/analyzer/     uses core's clock statistics for its Tempo card and clock jitter
apps/timing/       test runners, self-test, setups, report cards, compare, wiring guides
site/              start page
```

- **Reused:** capture (several inputs, one timeline), timing statistics and the verdict scale (from Practice), device library, storage, design tokens.
- **Moved into `core`:** clock statistics (the Analyzer already computes clock jitter and drift; Miditiming needs the same numbers, stricter), and scheduled MIDI output (Practice already sends clock for backing).
- **New:** test runners (§6), the precision self-test (§7), setups and compare (§10), report cards and wiring guides (§5, §6).
- **Device library:** definitions get an optional `timing` field with setup hints per device (how to make it follow clock, how to make its sequencer send notes out, which port carries what). Hints are text, CC0 like the rest of the definitions.
- Same rule as before: code moves into `core` only when two apps use it; nothing in `core` imports from an app.

## 5. Screen layout

- **Top bar:** setup (name and picker), input and output ports, browser precision badge ("±0.1 ms" or "±1 ms", from §7), export.
- **Test list (left):** the tests with the last verdict for the current setup next to each, and the self-test at the top.
- **Run panel (centre):**
  - *Before a run:* a wiring diagram (boxes and arrows: "Miditiming out → TR-8S MIDI in; TR-8S MIDI out → Miditiming in"), device hints from the library, settings (tempo, duration), Start.
  - *During a run:* elapsed time and sample count, live numbers, a live chart (histogram or offset over time), Stop. The run can be stopped early; it is then marked *short*.
- **Report card (right, after a run):** verdict, key numbers, one chart, setup, browser and precision, date, duration, samples. Buttons: run again, compare, export.
- **Compare view:** 2–4 runs of the same test side by side (§10).

## 6. Tests

All tests share one timeline: MIDI input timestamps and scheduled output timestamps on `performance.now()`. Durations are defaults; each test has a quick and a long option.

### 6.1 Clock stability (listen)

*Does this device send a steady clock, and at the tempo it says?*

- **Wiring:** device MIDI out → Miditiming in. The device runs as master, playing or just running its transport.
- **Duration:** 2 minutes (about 5,800 pulses at 120 BPM); long: 10 or 30 minutes.
- **Measures:**
  - **Interval jitter:** each pulse interval against the median interval; P50 and P99 of the absolute deviation, and the max.
  - **Phase jitter:** pulse times against a straight line fitted through all pulses. This is what a following device's clock tracking sees; interval jitter alone overstates it.
  - **Tempo accuracy:** the fitted line's slope gives the true tempo to 0.01 BPM and the deviation from the nominal tempo in ppm (when the user enters the tempo set on the device).
  - **Drift over time:** tempo per 10-second window, as a line; shows warm-up drift or slow wander.
  - **Dropped and extra pulses:** intervals near 2× or 0.5× the median are counted separately and kept out of the jitter figures.
  - Start, Stop and Continue are logged with their times.
- **Note:** the computer's own clock is the reference, accurate to roughly ±50 ppm. Tempo accuracy below that is shown as "within the reference's accuracy".

### 6.2 Clock follow

*When this device follows a clock, how steadily does it play?*

- **Wiring:** Miditiming out → device in; device out → Miditiming in. The device follows external clock and its sequencer plays a pattern with a note on every 16th (or every beat) that it sends to MIDI out. Device hints say how.
- **Miditiming sends** a steady clock at the chosen tempo (default 120 BPM) with Start, scheduled ahead on the output.
- **Duration:** 2 minutes.
- **Measures:**
  - **Follow offset:** the median offset of the device's notes against the expected 16th positions. A constant offset can be compensated; it is reported, not judged, and flagged when above 10 ms.
  - **Follow spread:** the spread of those offsets (P99 − P1 and standard deviation). This is the main verdict number: how steady the device is when slaved.
  - **Start response:** time from Start to the first note.
  - **Tempo change response** (optional): halfway, the tempo steps from 120 to 125 BPM; the number of beats until the spread is back within *acceptable*.
- The reference is the scheduled send times. The outgoing path's own jitter is known from the loopback self-test (§7) and shown with the result.

### 6.3 Round-trip latency

*How long does a message take out and back, and how much does that vary?*

- **Wiring:** a loopback cable (interface DIN out → DIN in), or a device with MIDI thru / soft thru in the chain.
- **Runs** 500 Note On pings at random intervals (40–80 ms) so the pings don't line up with USB polling, matches each returning note by pitch and velocity, and measures the delay.
- **Measures:** median, P99, min and max delay, spread (P99 − median), lost messages.
- **Under load** (optional): the same pings while Miditiming also sends a stream of CC messages (100 to 1,000 per second) on the same output. Shows congestion on DIN (about 1 ms per 3-byte message at 31.25 kbaud) and in interfaces.
- **Note:** round trip is out + in; the two halves are often unequal, so one-way latency is not estimated.

### 6.4 Drift between devices

*Do two devices on one clock stay together?*

- **Wiring:** both devices follow the same clock, either from Miditiming or from one of them as master (user chooses). Each sends a note on every beat to Miditiming, on its own input port or on separate channels through a merge.
- **Duration:** 10 minutes; long: 30.
- **Measures:** offset of device B against device A per beat: mean (one consistently behind the other), spread, and the trend in ms per minute.
- **Free-run variant:** no clock, both devices on their internal clock at the same tempo. The trend then shows their tempo mismatch, in musician language: "a 16th apart after 7 minutes".

### 6.5 Miditiming's own clock

*How steady is the clock this browser sends?* Clock sent by Miditiming through a loopback cable and received again, analysed as in §6.1. This shows whether the browser and interface are good enough to act as the clock source in §6.2 and §6.4. It is run as part of the self-test (§7) and can be run on its own.

## 7. Precision self-test

Every measurement is only as good as the timestamps under it. The self-test runs first (and again when the browser, OS or interface changes) and sets the **measurement floor** for the setup.

- **Timestamp resolution:** the smallest step between input timestamps over a burst of incoming messages, and whether timestamps are quantized (e.g. to 1 ms).
- **Output scheduling:** with a loopback cable, the jitter of scheduled sends (§6.5).
- **Result:** a floor per direction, e.g. "input ±0.1 ms, output ±0.6 ms", shown in the top bar and stored with every report.
- **Cross-origin isolation:** browsers give finer timers to cross-origin isolated pages. The `/timing` path is served with COOP/COEP headers from a Cloudflare `_headers` file (static, no server code), only on that path so the other tools are not affected. The spike checks that Web MIDI works and that precision improves.
- **Using the floor:** when the floor is larger than half the *tight* threshold of a test, the verdict cannot separate *tight* from *acceptable* and reads "tight or acceptable (this browser can't tell)", with a pointer to a more precise browser or the desktop app.

## 8. Verdicts: what good looks like

Same wording as the rest of Miditools: *tight / acceptable / loose*, plus *can't tell* (§7). Each verdict names the number it is based on. All thresholds are starting values, kept in one config file and tuned in the test with real gear (§16).

For scale: one 16th at 120 BPM is 125 ms; a clock pulse is 20.8 ms; a 3-byte DIN message takes about 1 ms on the wire; USB full-speed MIDI is polled every 1 ms; flams start to be heard at roughly 10 ms between hits.

| Test | Verdict based on | Tight | Acceptable | Loose |
| --- | --- | --- | --- | --- |
| Clock stability | Phase jitter, P99 | ≤ 1 ms | ≤ 3 ms | > 3 ms, or any dropped/extra pulse |
| Clock stability | Tempo accuracy | ≤ 100 ppm | ≤ 1,000 ppm (0.1%) | > 1,000 ppm |
| Clock follow | Follow spread (P99 − P1) | ≤ 2 ms | ≤ 6 ms | > 6 ms |
| Round-trip latency | Median and spread (P99 − median) | ≤ 3 ms and ≤ 1 ms | ≤ 8 ms and ≤ 3 ms | above either |
| Drift between devices | Mean offset and trend | ≤ 2 ms and ≤ 1 ms/min | ≤ 5 ms and ≤ 5 ms/min | above either |

- Where a test has two numbers, the worse one decides.
- Interval jitter is always shown, but phase jitter decides, because following devices smooth the clock.
- A run stopped early, or with too few samples (fewer than 1,000 pulses or 200 pings), gets its verdict marked *short*.
- **Advice line** under the verdict, in plain words, only when there is something to do: "TR-8S plays 6 ms late when slaved: set its track delay in the Deluge to −6 ms", "Spread doubled on the hub: try a direct port".

## 9. Statistics

- Percentiles over all samples of a run; no smoothing before statistics.
- Phase jitter from a least-squares line through pulse number vs time; the residuals are the jitter, the slope the tempo.
- Outliers are not removed silently: dropped and extra pulses and lost pings are counted and shown; they are only kept out of the jitter and latency figures.
- Charts: interval histogram (log scale), offset over time with a rolling median, cumulative distribution (CDF) for compare. Drawn on `<canvas>`; 30 minutes of clock at 120 BPM is about 86,000 points.
- All raw timestamps are kept with the run, so a run can be re-analysed when the statistics change.

## 10. Setups, reports and compare

- **Setup:** a name plus a short description ("Deluge → hub → MacBook, TR-8S on DIN via MIO"), the ports used, browser, OS and the self-test floor. The user creates setups; Miditiming suggests a new one when the ports or browser change.
- **Report card per run:** verdict, key numbers, one chart, setup, precision, date, duration, samples, advice line.
- **Compare:** pick 2–4 runs of the same test (usually from different setups): overlaid CDFs, a table of the key numbers, and one line on the difference ("The hub adds 0.8 ms median and doubles the P99 spread").
- **Export:** a run or a comparison as JSON (all raw timestamps, re-importable), CSV (samples), and a printable report (print stylesheet, so the browser saves it as PDF).

## 11. Storage

- **Local only,** through `core`'s storage interface (browser storage now, an app data folder in the desktop app); no account.
- Setups, runs (summary plus raw timestamps), self-test results, test settings.
- Raw data of long runs is a few hundred kB; the storage view shows space used and lets the user delete old runs.

## 12. UI and design principles

Same rules as `DESIGN.md`, dark studio variant:

- **One glance:** the verdict first, then the few numbers behind it, then the chart; everything else behind a "details" toggle.
- **Musician language with engineer numbers:** "late", "steady", "drifts apart", next to ms, P99 and ppm. No unexplained jargon: every statistic has a one-line explanation on hover or focus.
- **Colour discipline:** verdicts in lightness of the one data colour, *loose* and warnings in the amber accent; never colour alone (verdict always written out).
- **Honest results:** precision on every result; *can't tell* and *short* are visible states, not footnotes.
- **Anti-references:** no gauges with needles, no gradients, glow or emoji, no marketing copy.
- **Designed states:** no MIDI device, permission denied, Safari not supported, port busy (Windows allows one app per port), nothing coming in ("no clock received: is the device set to send clock?"), loopback not connected, notes coming back on the wrong port, tab hidden during a run (§16), cross-origin isolation unavailable.
- **Accessibility:** real buttons, visible focus, everything reachable by keyboard, contrast 4.5:1 for text, charts with a table alternative.

## 13. Technology and hosting

- TypeScript, Vite; MIT licence; third-party notices and a CI licence check.
- One static site on Cloudflare at `miditools.parrotlife.nl`, Miditiming at `/timing`, with COOP/COEP headers on that path only (§7).
- Web MIDI API (Chrome, Edge, Firefox on desktop; not Safari/iOS). Input timestamps from `MIDIMessageEvent.timeStamp`; output scheduled with `MIDIOutput.send(data, timestamp)`, about 200 ms ahead, refilled from a worker so main-thread work doesn't delay it.
- Statistics in a Web Worker; charts on `<canvas>`.
- No third-party chart or statistics library needed; percentiles and a line fit are a few dozen lines in `core`.

## 14. Prior art

| Project | What it is | Relevance |
| --- | --- | --- |
| **MIDI-OX** (Windows) and **MIDI Monitor** by Snoize (macOS) | MIDI monitors with timestamps | Show messages and times, but no jitter statistics, verdicts or compare |
| **Innerclock Systems** | Published measurements of MIDI clock jitter from DAWs and hardware; sells sync hardware | Reference for test method and for what hardware clocks achieve |
| **E-RM midiclock+ / multiclock** | Hardware clock generators | Reference for what a dedicated clock achieves |
| **RTL Utility** (Oblique Audio) | Audio round-trip latency measurement | Reference for how to present latency results: a few numbers, one verdict |
| **Analyzer** (Miditools) | Live clock jitter and tempo on the Tempo card | Same clock statistics, from `core` |

Miditiming's edge: guided, repeatable tests for clock *and* latency *and* drift, verdicts with the precision behind them, comparisons between setups, free and in the browser.

## 15. Desktop app (later)

The Tauri desktop app (see *Miditools — Overview proposal*) benefits Miditiming most of all the tools. Native MIDI gives driver-level input timestamps, so the *tight* end of every verdict can be trusted on every OS, and no tab throttling. `midir` has no scheduled output, so the desktop app sends clock and pings from its own high-priority thread. Because MIDI and storage sit behind `core`'s interfaces, the tests, statistics and reports need no changes. The self-test (§7) simply reports a smaller floor.

## 16. Risks

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Input timestamps coarse in some browsers or OSes (Firefox's reduced timer precision, Windows' older MIDI stack) | Can't separate *tight* from *acceptable* | Cross-origin isolation (§7); self-test sets the floor; *can't tell* instead of a guess; desktop app later |
| Output scheduling jitter in the browser | Clock follow and drift tests blurred by Miditiming's own clock | Measure it (§6.5); show it with the result; let a hardware device be the master in §6.4 |
| Tab hidden or computer busy during a run (background tabs are throttled) | Clock stops or stutters mid-test | Refill from a worker, schedule ahead; detect visibility changes and mark the run invalid; "keep this tab visible" in the run panel |
| Device setup is the hard part (clock follow on, notes out on, right port) | Tests fail or measure the wrong thing | Wiring diagrams, device hints in the library, designed "nothing coming in" states that say what to check |
| The computer's clock as reference (±50 ppm) | Tempo accuracy limited | Say so with the result (§6.1) |
| Windows: a port can be open in one app only | Port busy errors | Designed state naming the likely cause (DAW open) |
| Late feedback (everything ships at once) | Thresholds or guides that are wrong only show with real gear | Build straight to production; right after the build, a structured test with real gear: every test, Chrome and Firefox, direct vs hub, DIN vs USB; tune thresholds; fixes in a follow-up session |

**Before building: a short spike, the first step of the build session, with throwaway code.** Measure input timestamp resolution in Chrome, Edge and Firefox, with and without cross-origin isolation; check Web MIDI works under COOP/COEP; measure output scheduling jitter through a loopback cable; run a 30-minute clock send with the tab visible and hidden to see throttling.

## 17. Testing and acceptance

**Simulated ports.** `core`'s MIDI interface gets a simulated port with programmable behaviour: a clock with a given tempo error, jitter distribution, drift and dropped pulses; a loopback with a given delay distribution and losses; a following device with a given offset and spread. During the build, Claude Code runs every test against these, so the live path is tested without hardware. In the same spirit as the other tools' rendered fixtures: each simulated case comes with its expected numbers and verdict (`<case>.expected.json`, with tolerances).

- Cases: a perfect clock; a clock with 0.5 ms and 4 ms jitter; a clock 0.2% slow; a clock with two dropped pulses; warm-up drift; a loopback at 2 ms ± 0.3 ms and at 7 ms with a heavy tail; a loopback that loses messages under load; a follower 6 ms late with 1 ms spread; two devices drifting apart at 3 ms/min; a coarse 1 ms timestamp floor (verdict must read *can't tell*).
- Unit tests for percentiles, the line fit, dropped-pulse detection, ping matching and the verdict rules.
- Report cards and compare rendered for every case.
- After the build: the structured test with real gear (§16): loopback cable on the interface, Deluge as master, TR-8S and TB-3 as followers, direct vs hub, Chrome vs Firefox.
- **Usability test:** two or three musicians who haven't seen the tool, without help: run the self-test, measure their master clock, measure one device following, change one thing in the setup, compare. Target: under ten minutes and no questions.

## 18. Build order within the release

1. `core`: clock statistics moved from the Analyzer, scheduled output, simulated ports.
2. Self-test and precision floor.
3. Clock stability, round-trip latency (need only one cable or one device).
4. Clock follow, drift between devices.
5. Setups, report cards, compare, export.

## 19. Open points

- **MIDI-to-sound latency** after v1: send a note, record the device's audio through an audio input, measure the delay to the sound. Very useful (it's what you hear), but needs audio input and onset detection.
- **Sub-millisecond reference** through an audio interface (clock or notes compared against sample-accurate audio), for setups beyond what Web MIDI timestamps can show.
- Whether exported results should get a simple shared format so users can compare their setups with others without a server.
- Thresholds (§8) after the test with real gear.
