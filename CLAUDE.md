# Miditools

Project instructions for Claude Code. This file is loaded automatically at the
start of every session in this folder.

## Overview

Miditools: a family of browser MIDI tools (Score, Analyzer, Practice, Timing, Librarian, Toolbox, Profiles) in one repository and one site (TypeScript + Vite). This repository is still named `midiscore`; it will be renamed `miditools`. Today it contains Score (live MIDI or MIDI files to editable notation, Verovio for engraving). Static site deployed to Cloudflare Workers by GitHub Actions.

## Specs

- Start with `docs/Miditools — Core and conventions.md`: it governs everything the tools share, and wins where a tool proposal disagrees.
- `docs/Miditools — Overview proposal.md` for the big picture; one `docs/<Tool> — Proposal.md` per tool (Score's is `docs/Score — Proposal.md`).
- UI design: `DESIGN.md`.


## Conventions

- Platform: Windows 11 (PowerShell is the primary shell).

## Commands

- `npm run dev` — dev server on http://localhost:5173 (pick "Demo sequencer (simulated)" as input to test without hardware)
- `npm test` — vitest (MusicXML tests use jsdom)
- `npm run build` — tsc + vite build to dist/
- `npm run check:licenses`, `npm run check:dist` — CI gates
- Verovio is loaded at runtime from public/vendor/verovio (copied unmodified from node_modules/verovio/dist; LGPL — keep it a separate file).

## Deploy and hub

- Deploy is automatic on push to `main` (`.github/workflows/ci.yml`: checks, build, `wrangler deploy` with the repo secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`). Never deploy by hand.
- After creating, deploying or moving this project: update `projects.json` in the hub repo (and `vault-notes.json`) and the Obsidian note `Projects/midiscore.md`.
- Commit with the GitHub noreply address, never a parrotlife.nl alias.
