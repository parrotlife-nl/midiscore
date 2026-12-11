# Miditools

| | |
|---|---|
| **Status** | Live |
| **Live** | https://miditools.parrotlife.nl |
| **Hosting** | Cloudflare Worker `miditools`: static assets from `dist/` (`wrangler.jsonc`) |
| **Deploy** | Automatic on push to `main` (GitHub Actions: checks, build, then `wrangler deploy`) |
| **Hub** | https://parrotlife.nl |

A family of browser MIDI tools: Score, Analyzer, Practice, Timing, Librarian,
Toolbox and Profiles (see `docs/`). Today the repository contains Score.

**Score**: record MIDI, get sheet music. Score turns what your
sequencer, drum machine or keyboard plays, or a MIDI file, into readable,
editable notation. Export to PDF, MIDI and MusicXML. Everything runs in your
browser; nothing is uploaded.

- **Live recording** over Web MIDI, following MIDI clock (tempo and bar 1 from
  your device) or your BPM with a count-in. A piano roll and provisional
  notation follow along while you play.
- **Transcription** with per-beat grid choice (16ths, triplets, 32nds), swing
  detection, key and meter detection, drum notation with a configurable drum
  map, chord symbols, dynamics, accents, staccato, slurs, ties and beams.
- **Editing**: select notes, change pitch or duration, respell, ties, dots,
  articulations, chord symbols, clef and key; undo and redo; re-transcribe a bar
  range without losing edits elsewhere.
- **Playback** with built-in sounds or to a MIDI output, with a score cursor.
- **Export**: PDF (A4 or Letter), MIDI (as notated or as played), MusicXML 4.0,
  and a project file. Work is saved in the browser automatically.

Browsers: Chrome, Edge and Opera; Firefox after it installs a site permission
add-on. Safari has no Web MIDI, so it can open MIDI files but not record.

No hardware? Choose **Demo sequencer (simulated)** as MIDI input.

The design and its reasoning are in [docs/Score — Proposal.md](docs/Score%20—%20Proposal.md) and
[DESIGN.md](DESIGN.md).

## Development

Requires Node.js 22 or newer.

```sh
npm install
npm run dev          # http://localhost:5173 (start page), /score/ for Score
npm test             # unit and round-trip tests
npm run build        # type check and production build to dist/
npm run check:licenses
npm run check:dist
```

Code layout (Core spec §3):

- `packages/core`: runtime for every tool: Web MIDI and the demo sequencer
  (`capture`), raw recordings and fractions (`model`), MIDI file read and write
  (`files`), timeline and bar grid (`timeline`), key, spelling, chords,
  quantize and swing (`theory`), built-in sound (`sound`), browser storage
  (`storage`).
- `packages/notation`: score model and settings, transcription, engraving
  (MEI and Verovio), MusicXML, score playback and MIDI export.
- `packages/ui`: design tokens, piano roll, DOM helpers.
- `apps/score`: the Score app (`/score/`).
- `site`: the start page (`/`).

Each package is imported by its name only (`@miditools/core`, never a file
inside it); `tests/architecture.test.ts` enforces the dependency rules.
Package tests sit in `packages/<name>/tests`, shared fixtures in `tests/fixtures`.

## Deployment

The site is static and is served by Cloudflare Workers static assets
(`wrangler.jsonc`, Worker `miditools`, custom domain miditools.parrotlife.nl). GitHub Actions builds and checks every push; pushes to
`main` deploy when the repository has two secrets:

- `CLOUDFLARE_API_TOKEN`: an API token with the *Edit Cloudflare Workers* template
- `CLOUDFLARE_ACCOUNT_ID`: your Cloudflare account id

Without them the deploy step is skipped. Never deploy by hand.

## Licence

MIT, see [LICENSE](LICENSE). Verovio (LGPL-3.0) is shipped unmodified as a
separate, replaceable file; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
