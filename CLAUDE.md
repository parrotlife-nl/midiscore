# Midiscore

Project instructions for Claude Code. This file is loaded automatically at the
start of every session in this folder.

## Overview

Browser tool that turns live MIDI or MIDI files into editable notation (TypeScript + Vite, Verovio for engraving). Spec: docs/PROPOSAL.md; UI design: DESIGN.md. Static site deployed to Cloudflare Workers by GitHub Actions.


## Conventions

- Platform: Windows 11 (PowerShell is the primary shell).

## Commands

- `npm run dev` — dev server on http://localhost:5173 (pick "Demo sequencer (simulated)" as input to test without hardware)
- `npm test` — vitest (MusicXML tests use jsdom)
- `npm run build` — tsc + vite build to dist/
- `npm run check:licenses`, `npm run check:dist` — CI gates
- Verovio is loaded at runtime from public/vendor/verovio (copied unmodified from node_modules/verovio/dist; LGPL — keep it a separate file).
