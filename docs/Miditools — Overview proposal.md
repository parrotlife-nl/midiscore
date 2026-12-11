# Miditools — Overview proposal

Dec 11, 2026 · @Joris · Draft

*A family of six small, focused MIDI tools for musicians with hardware gear, sharing one core, one design and one site. This is the high-level picture; each tool gets its own detailed proposal before it is built.*

## 1. The idea

Musicians with synths, drum machines and keyboards have plenty of instruments but few good tools around them: to see what they played, understand it, practise it, look after their files and sounds, and check that their setup is tight. Miditools fills that gap with six tools that each do one thing well, run in the browser (later also as a desktop app), and work with any MIDI gear.

## 2. The six tools at a glance

| Tool | In one line | Status |
| --- | --- | --- |
| **Score** | Turns MIDI into editable sheet music; PDF, MIDI and MusicXML export | Live (as Midiscore) |
| **Analyzer** | Live dashboard of what is played: tempo, key, chords, timing, groove | Detailed proposal ready |
| **Practice** | Learn to play: notes and timing, falling notes or notation, scored per take | Idea |
| **File toolbox** | Batch-edit MIDI files: split, merge, transpose, quantize, convert, clean | Idea |
| **Clock & latency lab** | Measure clock stability, latency and drift of your gear and setup | Idea |
| **Librarian** | Back up, browse and restore sounds and sequencer patterns of your devices | Idea |

## 3. Score

**For:** seeing and keeping what you played or programmed as readable notation.

- One staff per channel, drum staves, automatic key, clef and meter handling, chord symbols.
- Simple editing; PDF (A4/Letter), MIDI and MusicXML export; MIDI and MusicXML import.
- Details: *Midiscore — Proposal*.

## 4. Analyzer

**For:** understanding what is being played, live and at a glance.

- Big readouts for tempo, key and current chord; question cards (Which notes? In time? How does it groove? What repeats?), a "describe it" line, MIDI activity, markers.
- Drag, resize and remove cards; card library; per-card view options; starting layouts.
- Several inputs at once; General MIDI naming by default, adjustable per channel.
- Details: *Midianalyzer — Proposal*.

## 5. Practice

**For:** learning to play keyboard parts, and tightening your timing.

- **Two modes:** *timing* (play along with a pattern, see how tight you are per beat and per voice) and *notes + timing* (learn a part).
- **Views:** falling notes (game-like) or real notation (reusing Score's engraving), with a piano keyboard at the bottom.
- **Practice aids:** wait mode (the song pauses until the right note is played), loop a section, slow down, one hand at a time, metronome and count-in.
- **Feedback:** a score per take, misses and timing per hand shown with the Analyzer's metrics, progress over takes.
- **Material:** any MIDI file of your own, plus exercise packs (scales, arpeggios, melodies, basslines per key and difficulty) rendered up front by a MIDI generator and shipped as files. Live generation of endless exercises would need a port of a generator to the browser: a possible later step.
- **Known alternatives:** Synthesia (commercial), Neothesia and PianoBooster (open source, GPL). Miditools' edge: your own files and gear, real analysis, notation view.

## 6. File toolbox

**For:** fixing and converting MIDI files without opening a DAW.

- Drop one or more files; see their tracks, channels, tempo map and length.
- Operations, alone or chained: split per channel or track, merge files, transpose, quantize (with strength), change tempo, shift or trim, remove empty tracks, fix stuck notes and overlaps, rename tracks, convert type 0 ↔ 1, apply a General MIDI drum map or a user's own mapping.
- Preview by playing back before and after; batch export.
- Fully offline in the browser; most building blocks already exist in the shared core.

## 7. Clock & latency lab

**For:** knowing how tight your setup really is.

- **Clock stability:** listen to a device's MIDI clock and show tempo, interval spread (P50/P99 jitter) and drift over time.
- **Clock source test:** Miditools sends clock, a device plays along and sends notes back; measure how steadily the device follows.
- **Round-trip latency:** send a note out, receive it back through a loopback cable or a device that echoes, and measure delay and spread.
- **Drift between devices:** two devices on one clock, how far apart they drift over minutes.
- **Reports:** a clear verdict per test (tight / acceptable / loose) with the numbers behind it, exportable, and comparable between setups (another cable, interface or USB hub).
- Best on the desktop app with native MIDI (precise timestamps); in the browser, precision differs per browser and is shown with each result.

## 8. Librarian

**For:** backing up, browsing and restoring the sounds and sequencer patterns stored in your devices, and sending new or edited ones back via SysEx or SD card.

**Device coverage.** Not limited to one brand: first the most used devices and formats, plus the devices the author owns. Reverb's best-seller lists give a first indication of what is widely used, with Roland, Elektron, Korg, Arturia, Akai and Moog prominent. The first wave is chosen in a research step.

## 9. What all tools share

- **One repository** (`parrotlife-nl/miditools`) with a shared `core`: MIDI capture (several inputs, clock), raw recording, timing, MIDI file import/export, key and chord detection, channel naming (General MIDI by default, user presets), piano roll, playback, project storage.
- **One site** (`miditools.parrotlife.nl`) with a start page and one path per tool; static hosting on Cloudflare, no server code.
- **One design** (`DESIGN.md`): music-software character, one accent colour, keyboard first, musician language, designed error states; light paper for Score, dark studio for the others.
- **One way of handling MIDI:** General MIDI by default, overrides and presets per user, exportable as JSON.
- **One library of device definitions **(data plus, where needed, a small decoder module). New devices are added by adding a definition, and users can contribute definitions for their own gear.
- **Interfaces for everything outside the browser:** MIDI, files and storage are only reached through interfaces in `core`, so a desktop app can swap them.
- **MIT licence**, licence check in CI, third-party notices.
- **Testing:** rendered fixture files with expected values, the demo sequencer for the live path, and a structured card-by-card or feature-by-feature test with real gear after each build.

## 10. Desktop app (later)

A Tauri desktop app for Windows, macOS and Linux, in the same repository, with native MIDI (`midir`): precise driver timestamps, no browser limits on SysEx, virtual MIDI ports on macOS and Linux. The Clock & latency lab and the Librarian benefit most. Because MIDI, files and storage sit behind interfaces from the start, this is a wrapper, not a rewrite.

## 11. Open points

- Order in which the four new tools get detailed proposals and are built.
- Which devices make the Librarian's first wave (after the research step).
- Whether Practice should get live exercise generation in the browser later, or stay with rendered packs.
