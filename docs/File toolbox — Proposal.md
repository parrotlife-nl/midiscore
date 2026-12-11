# File toolbox — Proposal

Dec 11, 2026 · @Joris · Draft

*A browser tool to inspect, fix, edit and convert MIDI files, one at a time or in batches, without opening a DAW. The File toolbox tool of Miditools, built on the same core as Score, Analyzer and Librarian.*

## 1. Summary

MIDI files pile up: DAW exports, patterns recorded from a groovebox, downloaded loops, takes captured in the Analyzer. Most need small fixes before they are useful: split per channel, transpose, quantize, fix stuck notes, remap the drums for another machine. Today that means opening a DAW, importing, fixing by hand, exporting, and doing it again for the next file.

The File toolbox does this in one place, in two ways that work together:

- **Edit one file:** open it, see what is inside, apply operations, fix single notes by hand in a piano roll, listen before and after, export.
- **Run a recipe over many files:** a saved, named chain of operations (for example *Clean DAW export → split per channel → map drums to TR-8S*) applied to a batch, with a report per file.

The two modes are connected. Each operation on a single file goes into its history, and that history can be saved as a recipe. A recipe can also be opened on one file to check it step by step.

It knows your gear through the **shared device definitions** that all Miditools tools use. It can map drums, channels and note ranges to a specific device, and check whether a file will play correctly on it. It reads and writes **standard MIDI files only**. Device formats are converted by the Librarian. The toolbox picks up files from the other tools (Score, Analyzer, Librarian) and hands its results back to them.

## 2. Existing tools

| Tool | What | Platform | Licence / price | Overlap and gap |
| --- | --- | --- | --- | --- |
| **signal** | Multi-track piano roll MIDI editor in the browser | Browser (also paid Mac/Windows apps) | MIT, free in the browser | Good hand editing and Web MIDI out. Composition-first: no recipes, batch processing or device awareness |
| **MidiEditor** | Piano-roll editor for MIDI files, with recording and playback | Desktop (Windows, Linux) | GPL-3.0, free; hasn't been updated since 2020 | Editing and quantizing. No batch processing, no browser version |
| **MidiKit** | MIDI file browser, editor and batch processor | Mac | ~$15 | Closest match to the batch idea. Mac only, General MIDI and arranger focus, no device mapping |
| **Small batch tools** | miditool, ValleyBell MidiTools, MIDI File Splitter, midicsv | Command line / Windows | Mostly free or open source | One job each (remap, split, volume, CSV round trip). Command lines, no preview |
| **Code libraries** | DryWetMIDI (.NET), mido (Python) | Code | MIT | Splitter, quantizer and merger as building blocks. For programmers |
| **DAWs** | Ableton, Logic, Bitwig, Reaper | Desktop | Commercial | Can do everything for one file at a time. Heavy for small fixes, no batches without scripting |

**Conclusion.** Hand editing in the browser exists (signal). Batch processing exists on the desktop or the command line (MidiKit, small tools). No tool combines **editing, reusable recipes and knowledge of the target device**, in the browser, as part of a family of tools that share files. That combination is the product.

## 3. Goals and non-goals

**Goals**

- Show what's inside a MIDI file at a glance: tracks, channels, tempo map, meter, length, and the problems it has.
- Apply operations to one file, with instant before/after preview and unlimited undo.
- Fix single notes by hand: move, resize, add, delete, change velocity.
- Save chains of operations as recipes, run them over many files, and share them as files.
- Map and check files for a specific device, using the shared device definitions.
- Never damage a file: the original is untouched, and a file that passes through with no operations comes out with exactly the same events.
- Exchange files with the other Miditools tools without download and upload.
- Run entirely in the browser: no backend, no account.

**Non-goals**

- **No device formats.** Reading or writing TR-8S patterns, Deluge XML or SysEx dumps belongs to the Librarian. The toolbox works on standard MIDI files only.
- No notation view or engraving (that's Score), and no live analysis dashboard (that's the Analyzer).
- No recording from MIDI inputs. Takes are recorded in the Analyzer and opened here.
- No audio: no audio tracks or sample editing. WAV rendering is a possible later step.
- Not a DAW: no arrangement view, mixer or plugins.

## 4. Users and setting

Musicians with hardware who move MIDI between machines, a DAW and the internet. Typical jobs:

- A DAW export with eight parts on one track: split it per channel and send each part to the right machine.
- A downloaded drum loop pack in General MIDI: remap all 200 files for the TR-8S in one run.
- A take recorded in the Analyzer, slightly loose: quantize it at 60 % strength, fix two wrong notes by hand, and send it to Score.
- A song too long for a groovebox: split it into 4-bar patterns that fit the device.

A single fix takes a minute or two. A batch run takes a few minutes, a few times a month.

## 5. Miditools: where the toolbox sits

A new app in the Miditools repository (`parrotlife-nl/miditools`), at `miditools.parrotlife.nl/toolbox`.

```
packages/core/      MIDI file import/export, piano roll, playback, storage,
                    quantize, key and chord detection, design tokens    ← reused
packages/devices/   device definitions (shared by all tools)            ← reused, gains a MIDI map section (§9)
apps/toolbox/       inspector, operations, recipes, editor, batch runner
```

- **Operations live in the app first.** An operation moves into `core` when a second tool needs it. Practice's slow-down and loop, for example, are likely to reuse the tempo and range operations.
- **The piano roll from `core` gains editing.** Score and the Analyzer use it read-only. Editing is added as an optional layer, so the other tools are unaffected.
- **Operations are pure functions** (file in, file out, no browser APIs). The same code runs in a Web Worker for batches, in tests, and later in a command-line runner (§17).
- Same design system, dark studio variant.

## 6. Screens and workflow

- **Shelf (start):** files opened in this session, files from the other tools (§11), and saved recipes. Drop files or a folder here, or pick from the shelf.
- **Inspector:** for the selected file:
  - **Summary:** type 0/1, resolution (PPQ), tracks and channels with names, tempo map, meter, length in bars and time, note count, and detected key and tempo from `core`.
  - **Problems list:** stuck notes, overlapping notes, notes without a note-off, duplicate notes, empty tracks, mixed channels on one track, tempo events in a type 1 file outside the first track, and anything that doesn't fit the chosen device (§9). Each problem has a **Fix** button that adds the matching operation.
- **Editor:** a piano roll with one lane per track or channel, drum lanes with voice names, and a velocity lane below. An **event list** shows CC, pitch bend, program changes, SysEx and meta events for detailed clean-up. A side panel lists the operations; the file's history (§8) sits on the right.
- **Before/after:** play the original and the edited version in turn (A/B toggle, same position), or see both piano rolls on top of each other with the changes highlighted.
- **Batch:** pick files and a recipe, see a dry run (what each file will become, with warnings), run it, and get a report per file. Download as a ZIP, or write to a folder.

## 7. Operations

Every operation has a clear name in musician language, a few options with sensible defaults, and a scope: whole file, selected tracks or channels, a time range, or selected notes.

| Group | Operations |
| --- | --- |
| **Structure** | Split per channel, per track, per port or per drum voice (one file per sound, for samplers); split at markers, every N bars, or at silences; merge files as tracks; join files one after another (patterns into a song); extract a range; repeat/loop N times; convert type 0 ↔ 1 |
| **Notes** | Transpose (semitones or octaves); fold into a key or scale; limit to a note range (fold octaves or drop); set, scale, compress or randomise velocity; fix lengths (legato, fixed length, staccato); remove duplicates; fix stuck notes and overlaps; humanize timing |
| **Timing** | Quantize: grid incl. triplets, strength, swing, start only or start and end, window. Shift; trim; insert or remove silence; set tempo; scale tempo; flatten the tempo map (keep the real-time feel, constant BPM); double or half time; set meter; change resolution (PPQ) |
| **Channels and tracks** | Change channel; rename tracks; remove empty tracks; remove or keep events by type (CC, pitch bend, aftertouch, program change, SysEx, meta); thin out dense CC data; reorder tracks |
| **Mapping** | General MIDI drum map; device maps from the shared definitions (§9); a user's own note or channel map; remap one note to another |
| **Device** | Fit to device: apply its channel layout and drum map, keep notes in its range, quantize to its step grid, split into patterns no longer than its limit. Check for device: report only, change nothing (§9) |

Quantize, key detection and General MIDI naming come from `core` (shared with Score and the Analyzer). Most of the remaining operations are small and well-defined, so wave 1 can include the whole table.

## 8. Recipes and history

**History.** Every change to an open file is a step in its history: the operations with their options, and hand edits. Undo and redo go through the history without limit. Any step can be switched off to hear the file without it.

**Recipes.** A recipe is an ordered list of operations with their options, a name and a short description.

- **Save from history:** select steps in a file's history → *Save as recipe*. Hand edits belong to one file, so they are left out, and the save dialog says so.
- **Build by hand:** add operations from the library, drag to reorder, set options.
- **Variables:** an option can be left open and asked at run time (e.g. *transpose by ?*, *target device ?*).
- **Conditions per step**, kept simple: *only for drum tracks*, *only channel 10*, *only if longer than 8 bars*.
- **Run on one file:** opens the file with the recipe as history steps, so each step can be checked, changed or switched off before export.
- **Run on many files:** the batch screen (§6) with a dry run first.
- **Output naming:** a pattern such as `{name}-{recipe}` or `{name}-ch{channel}` for split outputs. The tool never overwrites files with the same name; it adds a number.
- **Storage and sharing:** recipes are saved in browser storage and exported/imported as small JSON files (`.mtrecipe`), so users can share them.
- **Built-in starters:** *Clean up a DAW export*, *Split per channel*, *One file per drum sound*, *General MIDI drums → device*, *Make it fit device*.

```json
{
  "name": "GM loops → TR-8S",
  "steps": [
    { "op": "fixStuckNotes" },
    { "op": "removeEvents", "types": ["programChange", "sysex"] },
    { "op": "mapToDevice", "device": "roland-tr-8s", "map": "drums" },
    { "op": "quantize", "grid": "1/16", "strength": 1.0, "when": { "drumTracks": true } }
  ]
}
```

## 9. Device awareness

Device definitions belong to Miditools as a whole, in `packages/devices`, shared by every tool (overview §9). The Librarian uses their **storage** part (SysEx and file recipes). The toolbox needs a **MIDI map** part, which the Analyzer can use for naming too.

**MIDI map section, added to the definition format**

- **Parts and channels:** which channels the device listens on and for what (e.g. TR-8S: drum channel; Deluge: one channel per track as set by the user, with defaults).
- **Drum map:** note number → voice name for each drum voice, including alternatives where a device has several (TR-8S notes per instrument, *verify*).
- **Note range** per part, and polyphony where it matters (mono synths such as the TB-3).
- **Sequencer limits** when files are meant to end up as patterns: maximum pattern length, step resolution, number of patterns. Marked *verify* per device.
- **CC map:** names of the controllers the device responds to, for the event list and the Analyzer.

**What the toolbox does with it**

- **Map to device:** turn a General MIDI drum part (or another device's map) into this device's notes, with a mapping table the user can adjust before applying. Unmapped sounds are listed, never dropped silently.
- **Check for device:** a report on what won't play as intended: notes outside the range, drum notes with no voice, chords sent to a mono synth, parts on channels the device doesn't use, timing finer than the step grid, length over the pattern limit. Each finding offers the matching fix.
- **Fit to device:** the fixes from the check, as one operation, so it fits in recipes.
- **Play on the device:** send a track to the device's port and channel through Web MIDI (§12), to hear it on the real instrument.

Users who have no definition for a device can use a **user map** (the same fields, made in the toolbox). A user map can be exported and sent in as a definition, the same contribution path as in the Librarian.

## 10. Editing by hand

- **Notes:** select (click, drag a box, by pitch, by lane), move, resize, add (draw), delete, copy and paste, duplicate. Snap to the grid or free, with modifier keys.
- **Velocity lane:** drag bars, or draw a line across a selection.
- **Drum lanes:** one row per voice with names from the drum map or definition, so a drum part is edited like a step grid.
- **Event list:** CC, pitch bend, program changes, SysEx and meta events as rows: edit values, delete, filter by type.
- **Keyboard first:** arrows move the selection by grid steps; Shift+arrows change length; up/down change pitch; Alt/Option+up/down change velocity; Delete removes; Space plays and stops (as in all Miditools tools).
- Hand edits are steps in the file's history, like operations.
- **Limit on purpose:** no notation, no arrangement, no automation drawing beyond the event list. When a job needs more, the hand-off to Score or a DAW export is one click.

## 11. Working with the other tools

All Miditools tools run on one origin (`miditools.parrotlife.nl`), so they can share browser storage. `core` gets a small **shared shelf**: a list of MIDI files that any tool can put on it and any tool can open, with name, source tool and date.

| From | What comes to the toolbox | What goes back |
| --- | --- | --- |
| **Analyzer** | Recorded takes and sessions, as MIDI | Edited files to analyse again |
| **Score** | The MIDI behind a score | Edited files to engrave |
| **Practice** | — | Prepared practice material: one hand per track, slowed down, a looped section |
| **Librarian** | Patterns and songs from device backups, converted to MIDI by the Librarian; device files that already are MIDI files | Edited MIDI that the Librarian converts into the device's format and restores |

- **The boundary with the Librarian:** the Librarian converts between device formats and MIDI, and the toolbox works on the MIDI. This needs a *pattern as MIDI* export and a *MIDI as pattern* import in the Librarian, per device, as part of Read. These are not in the Librarian proposal yet (§18).
- Each file on the shelf keeps where it came from, so a pattern can travel *Librarian → toolbox → Librarian* and go back to the right device and slot.
- Plain download and upload always work too, for files from or to anywhere else.

## 12. Playback

- **Built-in sound** from `core` playback, with General MIDI sounds and drum names, so the toolbox works without any gear.
- **To hardware** through Web MIDI out: pick a port and channel per track, or let the device definition set it.
- **Loop a range** while editing; the playhead follows in the piano roll.
- **A/B:** switch between original and edited at the same position.

## 13. UI and design principles

Same rules as `DESIGN.md`, dark studio variant:

- **Musician language:** "parts", "drums", "bars", "notes", not "events", "deltas" or "payloads" (the event list is the one place where raw MIDI words appear).
- **Show the change:** every operation shows its effect before it's applied, highlighted in the piano roll, with numbers ("42 notes moved, 3 stuck notes fixed").
- **One accent colour** (amber) for actions that write files or send to a device; everything else neutral.
- **Designed states:** an empty shelf, a damaged or non-standard file (opened as far as possible, with what was skipped), a very large file, an empty result after an operation, a batch with errors in some files, no MIDI output (built-in sound only), Safari.
- **Accessibility:** keyboard control of the editor and the recipe builder, visible focus, contrast 4.5:1 for text.

## 14. Technology

- TypeScript, Vite; MIT licence, licence check in CI; static site on Cloudflare, no server code (as the other tools).
- MIDI file reading and writing from `core`, extended to keep **everything** it doesn't understand (unknown meta events, SysEx, track order, odd resolutions), so a file without changes comes out with identical events.
- Operations and batch runs in a **Web Worker**, so the editor stays smooth during a batch of hundreds of files.
- Piano roll on `<canvas>` (from `core`), side panels in HTML.
- Files: drag-and-drop and file picker everywhere; folder open and write through the File System Access API in Chrome and Edge; ZIP download as the fallback (JSZip, MIT, as in Score).
- Storage: shelf, recipes, user maps and open files in IndexedDB, with an export reminder.
- **Browser support:** the toolbox doesn't need Web MIDI except for playing to hardware. Safari, including iPad, can open, edit and export files with built-in sound. This makes it the only Miditools tool usable there (verify in the spike).

## 15. Risks

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Odd or damaged MIDI files from old tools and devices | Files that won't open, or change on export | Tolerant reader; keep unknown data; round-trip test on a large mixed corpus (§16); clear message about what was skipped |
| Hand editing grows into a DAW | Never finishes | Fixed editing scope (§10); hand-off to Score or DAW export for the rest |
| Device definitions don't have MIDI maps yet | Device features have nothing to work with | Add the MIDI map section to the format first; start with own gear (TR-8S, TR-8, TB-3, Deluge, minilogue xd, MBase 11) and General MIDI; user maps for the rest |
| Librarian conversion to and from MIDI doesn't exist yet | The Librarian link is empty at launch | Ship the toolbox with Analyzer, Score and file links first; add the Librarian link when its pattern ↔ MIDI conversion lands |
| Large files (orchestral, 50,000+ notes) | Slow editor | Canvas drawing and only visible lanes; measured in the spike |
| Operations interact in surprising ways (e.g. quantize after tempo flatten) | Wrong results in recipes | Dry run with preview; each operation tested alone and in common chains |
| Overwritten or lost output files | Lost work | Never overwrite: originals stay untouched, output names get a number on collision |

**Before building: a short spike, with throwaway code.** Round-trip a mixed corpus of MIDI files (type 0 and 1, odd resolutions, SysEx, damaged files) through the `core` reader and writer and compare events; edit a 50,000-note file in the piano roll; run a recipe over 500 files in a worker; open, edit and save a file in Safari on Mac and iPad; send a track to the TR-8S through Web MIDI with its drum map.

## 16. Testing and acceptance

- **Fixtures per operation:** a `<case>.mid` input, the operation and options, and a `<case>.expected.mid` or a list of expected events. The fixtures are rendered up front with known content, as for the Analyzer.
- **Round-trip corpus:** many real-world files (DAW exports, General MIDI files, groovebox exports, the author's own takes). Open and export with no operations must give the same events.
- **Property tests:** transpose +n then −n gives the original; split per channel then merge gives the same notes; quantize at 0 % changes nothing; a recipe gives the same result run on one file and in a batch.
- **Device checks:** each own-gear definition with a file that breaks every rule, and the expected findings.
- **Real-gear test after the build:** split a DAW export and play each part on its device; map a General MIDI loop pack for the TR-8S and play it; fit a song to a device's pattern limit.
- **Usability test:** two or three musicians, without help: open a file and find its problems, fix two notes by hand, save the changes as a recipe, run it on a folder of files. Target: under five minutes.

## 17. Later

- **Desktop app (Tauri):** direct folder access on every system, a watch folder that runs a recipe on new files, drag results straight into a DAW.
- **Command-line runner:** run recipes from a terminal or script (Node), using the same operations package.
- **Render to WAV** with the built-in sounds, for quick sharing.
- **Recipes in the device library:** ready-made recipes that ship with a definition ("General MIDI → this device").
- **MIDI 2.0 clip files**, when hardware and DAWs use them.

## 18. Open points

- **Name:** "File toolbox" for now; the family pattern (Midiscore, Midianalyzer, Midilibrarian) suggests a *Midi…* name.
- **Librarian proposal:** add *pattern as MIDI* export and *MIDI as pattern* import as part of Read, and make clear that device definitions are shared by all tools, not owned by the Librarian.
- **Analyzer proposal:** it says no device profiles are shipped; update it to use the shared definitions' MIDI map for naming.
- **MIDI map section:** agree its fields once, before the toolbox and the Librarian both start adding to the definition format.
- **Shared shelf:** confirm it belongs in `core` and which tools put files on it in their first release.
- Which own-gear MIDI maps and sequencer limits to verify first.

## Sources

- signal (MIT, browser MIDI editor): github.com/ryohey/signal, signalmidi.app
- MidiEditor (GPL-3.0): sourceforge.net/projects/midieditor; alternativeto.net/software/midieditor
- MidiKit (Mac, batch processor): apps.apple.com/app/id626730591
- miditool (batch remap and delete): github.com/ipatix/miditool
- ValleyBell MidiTools: github.com/ValleyBell/MidiTools
- MIDI File Splitter (split by markers): softpedia.com
- midicsv (lossless CSV round trip): fourmilab.ch/webtools/midicsv
- DryWetMIDI tools (splitter, quantizer, merger): melanchall.github.io/drywetmidi
