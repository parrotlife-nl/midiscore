# Brief to MIDAS — Shared device data and formats

Dec 11, 2026 · Draft for review (input for a MIDAS proposal and ADRs)

*MIDAS stays its own tool. This brief asks for the changes that make its inputs and outputs compatible with Miditools, so device knowledge is kept in one place and music moves between the two as standard files.*

## 1. Context

Miditools is a family of browser tools (Score, Analyzer, Practice, Timing, Librarian, Toolbox, Profiles) built around the same hardware rig. Its shared conventions are in *Miditools — Core and conventions*; its device data in *Profiles — Proposal*. The direction is **standards first**: standard MIDI files, MusicXML and `.syx` between tools, and MIDI Guide (the open CC, NRPN and note dataset, CC BY-SA 4.0) as the base for device data.

Today MIDAS keeps its own device knowledge (`processes/midi_engine/devices/profiles/*.json`, ADR-019) and its own music vocabulary (scales, modes, numerals, chord names, swing presets). Miditools needs the same knowledge. Keeping two copies would drift.

## 2. What changes in MIDAS

### 2.1 Device profiles come from Miditools Profiles

- **Source of truth moves:** CC numbers and notes come from MIDI Guide; MIDAS's engine fields (device type, pitch mode, polyphony, note range, registers, clock sync, accent and velocity response, voice ids, which CCs belong to which voice, CC type and centre) live in the Miditools extension (`engine` and `voices` sections).
- **MIDAS gets a sync script** that takes a pinned Miditools release, runs the MIDAS exporter (or downloads its output) and writes `devices/profiles/*.json`. MIDAS's own `profile.schema.json` stays the validator and the plugin contract (principle 5 unchanged); MIDAS has no runtime dependency on Miditools.
- **One-time migration:** the three current profiles (TR-8S, TB-3, minilogue xd) are converted into Miditools extensions. The regenerated files must equal today's field by field; any difference is either a MIDI Guide correction (reported upstream) or listed and decided.
- **Profile ids and voice ids stay as they are** (`tr8s`, `kick`, `hihat_closed`, `kick_alt`), so patterns, config and what Claude sees don't change.
- **The `midas-device-profile` skill** produces MIDI Guide CSV rows plus a Miditools extension instead of a MIDAS JSON file.
- **Licence:** the profile data becomes CC BY-SA 4.0 with attribution to MIDI Guide. MIDAS code is unaffected.

### 2.2 MIDI file import → Mode B

- New capability: a standard MIDI file (type 0 or 1) becomes a Mode B pattern (`bpm`, `bars`, `events` with `step`, `voice` or `pitch`, `velocity`, `duration`, `offset`, `device`).
- Device and voice resolved through `config.yaml` aliases and the profile's notes; unmapped notes reported, not dropped.
- Timing: steps are 16ths; off-grid timing becomes `offset` (±0.5 step); triplets become offsets; longer pieces get `bars`.
- This replaces any Miditools-specific export: Miditools tools only export standard MIDI files, and MIDAS imports them.
- Check: whether Mode B accepts `pitch` together with a `device` alias for melodic devices.

### 2.3 Shared music vocabulary

- MIDAS's `SCALES`, `KEY_MODES`, numeral and accidental convention, chord-name suffixes, `SWING_PRESETS` and drum voice ids are mirrored in the Miditools vocabulary file (`profiles/vocabulary/vocabulary.json`, CC0).
- MIDAS keeps its code tables; a test asserts that every MIDAS entry equals the vocabulary file's entry at the pinned version (MIDAS's tables are a subset: the vocabulary may hold more names), so they can't drift. Names don't change, so the prompt doesn't change.
- New names (e.g. *aeolian* as an alias of *minor*) are added in the vocabulary file first and only enter MIDAS through a normal decision.

### 2.4 Outputs Miditools can read

- **Renders as MIDI files:** the converter from #249 (render events → standard MIDI file) becomes a supported script, not a one-off.
- **Event logs as midicsv-style CSV:** optional export for rig-check and B0 renders, so Miditools tools and other scripts open them directly.
- **Fixtures** follow the shared convention: `<case>.mid` + `<case>.expected.json` (#249, extended later for Practice performances and Toolbox operations).

### 2.5 Timing figures

- Document the jitter gate's statistics (P50/P99 of absolute deviation, ms) as the shared definition; Miditools Timing uses the same.
- Miditools Timing can measure MIDAS from outside (the Pi as master clock, the TB-3 following it); rig session reports may refer to a Timing run. No MIDAS change beyond the documentation.

## 3. What does not change

The engine and real-time path, Mode A, the pattern schema Claude writes, the system prompt, the semantic value scale inside MIDAS, the generators, `config.yaml`'s device block.

## 4. Gates

- **B0** (`render_bars.py --compare`): byte-identical after the profile sync, since the regenerated profiles carry the same values; any listed difference that changes what plays needs its own decision.
- **Prompt eval:** not needed while names and the engine block are unchanged; needed if a profile difference changes what Claude sees.
- **Jitter gate:** not needed (no real-time change).
- New tests: profile sync equality, vocabulary equality, MIDI import → Mode B with fixtures.

## 5. Suggested MIDAS process

1. A proposal in `Specs/midas/Proposals/` based on this brief, reviewed in chat.
2. ADRs: **profile source and sync** (amends ADR-019) and **MIDI file import to Mode B**; vocabulary sharing as part of the first.
3. Issues, after the Miditools Profiles tool and its MIDAS exporter exist:
   - profile sync script + one-time migration + equality test;
   - vocabulary equality test;
   - MIDI import → Mode B;
   - render → MIDI and midicsv export as supported scripts;
   - jitter statistics documented.

## 6. Open questions

- Pinning mechanism: git submodule of the Miditools repository, or download of a release artifact by the sync script.
- Whether MIDAS also wants Miditools' `timing` hints or `sequencer` limits later (e.g. TB-3 pattern length for Mode B import).
- Whether the MIDAS web UI's Rig tab notation should eventually link to Miditools Score instead of keeping its own renderer.
