# Miditools — Core and conventions

Dec 11, 2026 · Draft

*What every Miditools tool shares: names, packages, runtime contracts, data formats, licences, design, hosting and testing. The tool proposals refer to this document instead of repeating it. Where a tool proposal and this document disagree, this document wins until the proposal is updated.*

## 1. Purpose

The seven tool proposals were written independently. This spec settles everything they share, so each tool can be built on a fixed foundation, in any order. It is deliberately short: the device data and its formats have their own proposal (*Profiles — Proposal*).

## 2. Product and names

- **Product:** Miditools. One site, one repository, one design.
- **Tools** (same name in the UI, the URL path and the app folder):

| Tool | Path and folder | In one line |
| --- | --- | --- |
| Score | `/score`, `apps/score` | MIDI to editable notation |
| Analyzer | `/analyzer`, `apps/analyzer` | Live analysis dashboard |
| Practice | `/practice`, `apps/practice` | Learn parts, tighten timing |
| Timing | `/timing`, `apps/timing` | Clock, latency and drift tests |
| Librarian | `/librarian`, `apps/librarian` | Back up and restore what is stored in devices |
| Toolbox | `/toolbox`, `apps/toolbox` | Inspect, fix and batch-edit MIDI files |
| Profiles | `/profiles`, `apps/profiles` | What Miditools knows about each device; the shared device data |

- The proposals' working names (Midiscore, Midianalyzer, Midipractice, Miditiming, Midilibrarian, File toolbox) are retired; documents are renamed *Score — Proposal* and so on.
- Repository: `parrotlife-nl/miditools` (today's `midiscore`, renamed). Site: `miditools.parrotlife.nl`, start page at `/`, `midiscore.parrotlife.nl` redirects to `/score`.

## 3. Repository and packages

```
packages/core/       runtime: MIDI, timeline, scheduler, storage, files, statistics,
                     music theory, sound, setups, precision, shelf, simulated ports,
                     profile API and vocabulary loading
packages/notation/   score model, transcription, engraving (Verovio), MusicXML
packages/ui/         design tokens, piano roll, timing visuals, channel panel,
                     transport, report and verdict components, designed states
profiles/            device data: MIDI Guide base, extensions, vocabulary, schemas
apps/<tool>/         one folder per tool; thin
site/                start page
```

**Rules**

- Apps depend on packages, never on each other. Packages never import from apps.
- `ui` and `notation` may use `core`; `core` uses nothing else in the repository.
- Packages are defined up front from this spec, not grown "when a second tool needs it". A tool may keep code in its own folder until a second tool needs it; then it moves to the package this spec names.
- Every app reads device data only through `core`'s profile API, which reads `profiles/` (see the Profiles proposal).

**Ownership** (where each shared capability lives)

| Capability | Package | Used by |
| --- | --- | --- |
| MIDI in/out, several ports, SysEx transport | core | all |
| Simulated ports (demo sequencer, clock, loopback, SysEx device) | core | all (tests, demos) |
| Timeline and scheduled output | core | Score, Analyzer, Practice, Timing, Toolbox |
| Raw recording, MIDI file read/write (lossless) | core | all but Profiles |
| Statistics (percentiles, line fit, timing and clock statistics) | core | Analyzer, Practice, Timing |
| Verdict scale and threshold tables | core | Analyzer, Practice, Timing |
| Precision self-test and setups | core | all live tools |
| Key, chords, spelling, quantize, swing | core | Score, Analyzer, Practice, Toolbox |
| Built-in sound, metronome, count-in | core | Score, Analyzer, Practice, Toolbox |
| Storage, files, shared shelf | core | all |
| Profile API, vocabulary | core | all |
| Score model, transcription, engraving (incl. grand staff), MusicXML | notation | Score, Practice |
| Piano roll (read-only, editable, replay modes), falling notes | ui | Score, Analyzer, Practice, Toolbox |
| Timing visuals ("In time?", groove strip) | ui | Analyzer, Practice, Timing |
| Report and verdict components | ui | Analyzer, Practice, Timing |
| Channel panel, device picker, drum-map view | ui | all live tools, Toolbox |

## 4. Runtime contracts

### 4.1 MIDI

- One interface for input and output. Web MIDI now; a native implementation (`midir`) in the desktop app later. Nothing outside `core` touches Web MIDI.
- **Several inputs and outputs at once.** A voice is identified by **port + channel**.
- SysEx is requested only by tools that need it (Librarian, Profiles' tester); the permission prompt is explained first.
- Devices are recognised by **port name** in every tool; an Identity Request (SysEx) is sent only by the Librarian and Profiles.
- **Simulated ports** with programmable behaviour: the demo sequencer (patterns, clock), a clock with tempo error, jitter, drift and dropped pulses, a loopback with a delay distribution and losses, a SysEx device that answers from fixtures.

### 4.2 Timeline and scheduling

- **Master clock: `performance.now()` in milliseconds.** MIDI input timestamps and scheduled sends already use it. Audio is mapped onto it (`AudioContext.getOutputTimestamp`), never the other way round.
- Judging and measuring always use timestamps on this timeline, never animation frames.
- **Scheduled output:** clock, Start/Stop, notes and pings scheduled about 200 ms ahead and refilled from a worker. One scheduler for all tools.

### 4.3 Precision and setups

- **Precision self-test** (implemented in `core`, shown in full in Timing), in two parts:
  - **Timestamp resolution** runs quietly the first time per browser and setup; the result, the **precision floor**, is shown by every live tool.
  - **Output scheduling jitter** needs a loopback cable, so it runs only in Timing (or when a loopback is present).
- **Setup:** a named combination of ports, cables and interface, with browser, OS, precision floor, MIDI round-trip latency (measured in Timing), audio output latency (calibrated in Practice's tap test), and the **device assignments**: per device an alias, its profile, port, channel and a polyphony override (as in MIDAS's `config.yaml`).
- Practice may reuse Timing's MIDI-side figures; audio output latency always comes from Practice's tap test, because Timing measures no audio.
- **Names:** channel names for a session ("Bass") live in the tool's project; voice display names belong to the device profile and are changed in Profiles.

### 4.4 Statistics and verdicts

- Percentiles over all samples, no smoothing first; jitter as P50/P99 of the absolute deviation, in ms. Same definitions as the MIDAS jitter gate, so numbers are comparable.
- **Verdict words, everywhere:** *tight / acceptable / loose*, plus the states *can't tell* (precision too coarse) and *short* (too few samples).
- **One threshold table per measurement type** in one config file in `core`. Tools add rows, never their own words. Each row names its statistic:

| Measurement | Statistic | Used by |
| --- | --- | --- |
| Performance spread | Standard deviation of note offsets after removing the mean (push/pull) | Analyzer, Practice |
| Clock jitter | P99 of absolute phase residuals (line fit through pulses) | Analyzer, Timing |
| Follow spread | P99 − P1 of offsets | Timing |
| Latency spread | P99 − median of delays | Timing |
| Drift | Mean offset and trend (ms per minute) | Timing |
- Practice's per-note grades use their own words: *on / close / off / missed*, plus *extra* for a played note that matches nothing.
- Close hits: the retrigger filter (default 8 ms) always stays below the flam window's lower bound (default 10 ms).

### 4.5 Music theory

- One implementation each of key detection (major/minor first, with an optional mode stage), chord recognition, spelling, quantize (grid incl. triplets, strength, swing, window) and swing measurement.
- Names come from the vocabulary file in `profiles/` (§5.4): mode names, numerals, chord suffixes, swing presets.
- **Swing** is shown as a percentage and, where it matches, a preset name. Conversion to a delay in steps (as MIDAS stores it): percentage = (1 + delay) ÷ 2 × 100 (delay 0.16 ≈ 58%).

### 4.6 Sound

- Built-in sound is **synthesized** (Web Audio oscillators and noise): no samples, no licences, works offline. A General MIDI sample set may come later, in `core`.
- Metronome and count-in (1 or 2 bars, accent on beat 1) from `core`.

### 4.7 Files, storage and the shelf

- **Files:** one interface for open, save, folder access (File System Access where available), ZIP (JSZip, MIT), and midicsv-style CSV read and write; native dialogs in the desktop app later.
- **Storage:** one IndexedDB database, one namespace per tool, a schema version per record type, one-time migrations (no runtime translation of old formats). A storage view (space used, delete) and export reminders, because browser storage can be cleared.
- **Shared shelf:** a list of MIDI files that any tool can put on and any tool can open, with name, source tool, date and (for Librarian files) device and slot. Producers in the first releases: Analyzer, Score, Practice, Toolbox, Librarian.

## 5. Data and interchange formats

**Standards first.** Where an industry format exists, Miditools uses it; own formats only where none exists.

### 5.1 Standard formats

| Data | Format |
| --- | --- |
| Notes | Standard MIDI File (read type 0 and 1, write type 1); MIDI Clip File later |
| Notation, key, chord symbols | MusicXML 4.0 (`.musicxml`, `.mxl`) |
| Raw device dumps | `.syx` |
| Event logs | MIDI file, plus midicsv-style CSV |
| Device CC, NRPN and note maps | MIDI Guide CSV (see the Profiles proposal) |
| Printable reports and scores | PDF |

### 5.2 Own files

All own files are JSON, or a ZIP whose `manifest.json` carries the envelope: `{"app": "miditools", "kind": "...", "schemaVersion": N, "created": "...", ...}`, schemas in `profiles/schemas/`.

| Extension | Kind | Tool |
| --- | --- | --- |
| `.mtproj` | Session or score project (raw recording, settings, model, markers) | Score, Analyzer |
| `.mtlib` | Device backup (ZIP: manifest, raw, decoded) | Librarian |
| `.mtrecipe` | Chain of operations | Toolbox |
| `.mtrun` | Test run or comparison with raw timestamps | Timing |
| `.mtprogress` | Practice history and takes | Practice |
| `.mtdevice` | Device profile extension or override | Profiles |
| `.mtpack` | Practice pack metadata (next to each exercise `.mid`) | Practice |

Result exports (analysis or take results as CSV or JSON) are plain exports, without the envelope.

### 5.3 Device profiles

Defined in the Profiles proposal: MIDI Guide data as the base, plus a Miditools extension for what MIDI Guide doesn't cover (engine fields, storage recipes, timing hints, display names). Every tool reads profiles through `core`; General MIDI is the built-in default profile. Profile ids are short, lower case, as in MIDAS (`tr8s`, `tb3`, `minilogue_xd`). Resolved profiles are published under `/data/profiles/<version>/`.

### 5.4 Music vocabulary

One data file in `profiles/vocabulary/`: scale and mode names with intervals (MusicXML mode names, plus MIDAS's extra scales), Roman-numeral and accidental convention, chord-name suffixes, swing presets, drum voice ids with their General MIDI notes. Shared with MIDAS (see *Brief to MIDAS*).

### 5.5 Test fixtures

`<case>.mid` (input), optional `<case>.take.mid` (a performance, Practice) or `<case>.expected.mid` (an operation result, Toolbox), and `<case>.expected.json` (expected values with tolerances). Simulated-port cases use the same `expected.json`.

## 6. Licences

| What | Licence |
| --- | --- |
| Code | MIT |
| Device profile data (`profiles/midi-guide/`, `extensions/`, `overrides/`, built on MIDI Guide) | CC BY-SA 4.0, with attribution to MIDI Guide |
| `profiles/vocabulary/`, `schemas/`, `general-midi/` | CC0 |
| `profiles/exporters/` (code) | MIT |
| Other own data: vocabulary, packs, fixtures, built-in recipes | CC0 |
| Verovio | LGPL-3.0, shipped as a separate unmodified file, no forks |

- No GPL or AGPL code is copied, in any tool; the Librarian works from documentation, own captures and permissively licensed code. Relicensing the repository is ruled out.
- `THIRD_PARTY_NOTICES.md` and a CI licence check with an allow-list (MIT, BSD, ISC, Apache-2.0, CC0, CC BY-SA for the profile data folders only, LGPL for Verovio only).

## 7. Design

- **`DESIGN.md` is the only source** for tokens and rules. Score uses the light paper variant; all other tools the dark studio variant.
- System UI and monospace fonts, no web fonts. One data colour (blue) and one accent (amber) for recording, writing to a device and anything needing attention; never colour alone.
- **Shared keys:** Space play/stop, R record, M marker, L loop, Ctrl/Cmd+Z undo, arrows move the selection or change the selected value (pitch, step). A tool may add keys, never reassign these.
- Musician language; every statistic has a one-line explanation.
- **Shared designed states:** no MIDI device, permission denied (MIDI or SysEx), Web MIDI not available (Safari, iOS), device unplugged, clock lost, nothing coming in, storage nearly full. Tools that work without Web MIDI (Toolbox, browsing in Profiles) stay usable in Safari and say which features need another browser.
- Accessibility: real controls, visible focus, keyboard reachable, contrast 4.5:1, charts with a table alternative.

## 8. Hosting

- One static site on Cloudflare (assets only, no Worker script), deployed by GitHub Actions on push to `main`.
- **Cross-origin isolation (COOP/COEP) for the whole site**, for finer timers in every live tool; everything is self-hosted, so nothing breaks. If the spike shows Web MIDI misbehaving under it, it applies to `/timing` only.
- Free-plan limits: no server code; deploys only from `main`; CI checks file sizes (≤ 25 MiB) and file count.

## 9. Testing

- **One harness:** the simulated ports (§4.1) and the fixture convention (§5.5) for every tool.
- **Rendered fixtures** from MIDAS (issue #249), extended with Practice performances and Toolbox operation cases; captured dumps and folders from the author's devices for the Librarian.
- After each build: a structured test with real gear, feature by feature; findings fixed in a follow-up session. Then a usability test with two or three musicians on the tool's main task.

## 10. Shared spike

Once, before the first tool built on the new `core`: timestamp precision in Chrome, Edge and Firefox, with and without cross-origin isolation; Web MIDI under COOP/COEP; output scheduling jitter through a loopback; MIDI input aligned with the audio clock over 10 minutes; a 30-minute clock send with the tab hidden; folder access in Chrome and Edge; Toolbox in Safari. Tool-specific checks (SysEx dumps, falling notes at 60 fps) are added to it.

## 11. Build order

1. **Foundation:** rename the repository; extract `core`, `notation` and `ui` from today's Midiscore code; add what isn't there yet: the scheduler, simulated ports, the precision self-test, statistics and verdict tables, the profile API and `profiles/` with General MIDI and the author's devices, and the grand staff in `notation`; run the shared spike.
2. **Tools in any order**, possibly in parallel, each against this spec.

## 12. Desktop app (later)

A Tauri app in the same repository (`apps/desktop`) with native MIDI (`midir`), native files and an app data folder, swapped in behind `core`'s interfaces. Benefits Timing, Librarian and Practice most. No tool changes needed.

## 13. Decisions

| # | Decision |
| --- | --- |
| 1 | Short tool names under Miditools; paths and folders follow |
| 2 | Packages defined up front: `core`, `notation`, `ui`, plus `profiles/` data |
| 3 | One verdict vocabulary with per-measurement thresholds and statistics; Practice grades on/close/off/missed/extra |
| 4 | `performance.now()` is the master timeline |
| 5 | One precision service and one setup model; cross-origin isolation site-wide |
| 6 | Code MIT; profile data CC BY-SA (MIDI Guide); other data CC0; no GPL/AGPL code |
| 7 | Device profiles: MIDI Guide base plus Miditools extension, General MIDI default; one concept for user-made profiles |
| 8 | Synthesized built-in sound |
| 9 | Shared shelf in `core` |
| 10 | Standards first: SMF, MusicXML, `.syx`, midicsv, MIDI Guide |
| 11 | Device data and its formats live in Miditools (Profiles tool); MIDAS syncs from it |

## 14. Changes to the tool proposals

Applied to all proposals on Dec 11, 2026 (step 5 of the harmonization); kept here as the record of what changed.

| Proposal | Changes |
| --- | --- |
| All | New names; replace shared sections (design, hosting, technology, desktop, Safari, late-feedback risk) by a reference to this spec; add a short "Uses from core" list |
| Score (Midiscore v2) | Several inputs; packages split; profiles instead of per-channel drum-map presets; stays phased |
| Analyzer | Naming from profiles, not "no profiles shipped"; clock statistics and timing visuals from `core`/`ui` |
| Practice | Engraving from `notation`, not `apps/score`; grades renamed; setups and precision from `core`; timeline per §4.2 |
| Timing | Precision self-test and setups move to `core`; device hints in profile extensions |
| Librarian | Device definitions become profiles (storage section); pattern → MIDI export as part of Read; SysEx transport in `core`; licence per §6 (no repository relicensing) |
| Toolbox | MIDI map section replaced by profiles; drop "one hand per track" for Practice; shelf in `core` |
| Overview | Seven tools incl. Profiles; points to this spec |

An independent review of all ten documents followed the same day; its fixes (shared key rule, names split between projects and profiles, one key-detection algorithm, grand staff in `notation`, profile ids and data path, the two-part self-test, the *extra* grade, statistics per threshold row, audio latency always from Practice's tap test) are applied in this version.
