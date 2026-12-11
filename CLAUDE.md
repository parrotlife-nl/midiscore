# Miditools

Project instructions for Claude Code. This file is loaded automatically at the
start of every session in this folder.

## Overview

Miditools: a family of browser MIDI tools (Score, Analyzer, Practice, Timing, Librarian, Toolbox, Profiles) in one repository and one site (TypeScript + Vite). Today it contains Score (live MIDI or MIDI files to editable notation, Verovio for engraving). Static site deployed to Cloudflare Workers by GitHub Actions.

## Specs

- Start with `docs/Miditools — Core and conventions.md`: it governs everything the tools share, and wins where a tool proposal disagrees.
- `docs/Miditools — Overview proposal.md` for the big picture; one `docs/<Tool> — Proposal.md` per tool (Score's is `docs/Score — Proposal.md`).
- How the work is organised (sessions, workstreams, waves, setup): `docs/Miditools — Build plan.md`.
- UI design: `DESIGN.md`.

## How this project runs

The whole project is built by Claude Code sessions, one per workstream, coordinated by a PM session. Nobody reviews or approves during development. Everything happens in GitHub.

- **Your issue is your memory.** Each workstream has one GitHub issue. At the start of a session and whenever you are messaged, read your issue and its latest comments, then `git log --oneline -10`. Write progress, decisions and questions there, never in this file or in the specs.
- **Two channels between sessions.** Direct session messages for quick pings (sessions are named `miditools-<workstream>`); issue comments starting with `To <workstream>:` for anything that must last. Whatever is settled in a direct message goes into your issue too, so a fresh session can continue from the issue alone.
- **Report to the PM** with a direct message when you open a pull request, finish a milestone, need something from another workstream, or are blocked. Don't wait to be asked.
- **Decide within the specs yourself.** Record each decision in your issue in one line with its reason. A decision that changes something shared (the Core spec, a `packages/` interface, a file format, a threshold) goes to the PM issue instead.
- **Keep issues slim:** one per workstream, plus the shared "Real-gear tests" issue (#58) for everything The Boss must do. Split one only when several sessions must work on the same thing; that thing then belongs in a package and goes under the Core issue.

## Ownership

| Area | Owner |
| --- | --- |
| `packages/core`, `packages/notation`, `packages/ui`, `profiles/`, CI, build and deploy config | Core session |
| `apps/<tool>` | That tool's session; never edit another tool's folder |
| `docs/`, this file, issues and labels, merging pull requests, the hub repository | PM session |

Need something in a package? Ask Core (`To core:` in the Core issue). Until it lands, keep a local version in your own app folder and replace it later (Core spec §3). Never wait idle for it.

## Git and pull requests

- Every session works in its own git worktree, `../miditools-<workstream>`, on branches named `<workstream>/<topic>`. Never touch another session's worktree; never commit to `main`.
- That base worktree stays where it is. Every extra worktree (a second topic, a subagent, a review) goes inside the main checkout, in `.worktrees/<name>`, which git and the project's tools ignore (`npm run check:worktrees` verifies this); `__probe__` is reserved for that check. Remove an extra worktree as soon as its pull request merges or its review ends.
- Small pull requests, one topic each. Keep a branch current by merging `main` into it, never by rebasing: force pushes are denied, and squash merges keep `main` linear anyway.
- Only the PM merges, with squash, after: CI green, the PR preview smoke-tested, and an approval from an independent review subagent posted on the PR.
- Commit with the GitHub noreply address, never a parrotlife.nl alias.

## Subagents

Use subagents to keep the main session's context small: one builds, one tests (unit tests, plus Playwright against the simulated ports and fixtures), and one reviews independently: it has not seen the work being produced and checks the result against the spec. The main session plans, coordinates and reports.

## needs-the-boss

The Boss can help at the very beginning (setup) and at the very end (testing on real machines). The Boss sleeps a lot and might be drunk: don't rely on The Boss.

- Think twice before asking. Can you do it alone? (A browser is logged in to GitHub and Cloudflare; there are scripts, simulated ports and fixtures.) Can the task be reshaped so it doesn't need The Boss? Can the work carry on around it?
- If The Boss is still needed: add one comment to the "Real-gear tests" issue (#58, labelled `needs-the-boss`), headed with your workstream name, with exactly what to do (numbered steps, at most 10 minutes), and continue with other work. Never block on it. Workstream issues never carry that label.
- Never write the owner's real name in issues, comments, code, docs, commits or pull requests. Where a reference is unavoidable, write "The Boss".

## Usage limits

The plan's usage limits (5-hour and weekly) are shared by every session, the PM included.

- **The PM stops everyone at 98 %** of either limit, so that every session, the PM too, can save its state before the hard limit. The PM reads usage on every wake-up, and every 15 minutes once a limit is above 90 %; a session that sees 98 % or more itself (Claude Code shows percent used and the reset time) stops and tells the PM.
- **Stop:** when you get "To all: usage stop" or see 98 %: finish the current step only if you can commit it within a minute. Otherwise commit the partial state to your branch (never `main`) and write in your issue where it stops and what comes next. Stop your running subagents, start no new ones, and end your turn.
- **Restart:** before stopping itself, the PM schedules a one-shot wake-up in its own session for 5 minutes after the reset. When it fires, the PM continues and sends every stopped session "To all: usage restart"; a session that doesn't answer is started again with its kickoff prompt and continues from its issue.
- Until the restart nobody works around the limit: no new sessions, no extra usage.

## Done for a workstream

- The spec's acceptance criteria pass with simulated ports and fixtures, including a Playwright test of the tool's main flow.
- It is deployed to production.
- A step-by-step real-gear test checklist is posted as a comment in the "Real-gear tests" issue (#58), headed with your workstream name. These tests never block other work; findings come back there as comments starting with the workstream name and are fixed in a follow-up.
- When the PM reports 95 % of the weekly usage limit, add a comment to #58, headed with your workstream name, with checklist steps for everything that has gone live since your last checklist.

## Conventions

- Platform: Windows 11 (PowerShell is the primary shell), Claude Code desktop; the machine is always on.
- Keep sessions cheap: read only the spec sections your task needs; search before reading; read large files in ranges.
- Code comments say why, not history.
- **No backward compatibility**, in code or docs. Change every caller in the same pull request instead of keeping shims, aliases, deprecated paths or fallbacks; no migrations of old saved data or files (another schema version is refused with a clear message). Docs describe the current design only: no change logs, "formerly", or "was X".

## Commands

- `npm run dev` — dev server on http://localhost:5173 (pick "Demo sequencer (simulated)" as input to test without hardware)
- `npm test` — vitest (MusicXML tests use jsdom)
- `npm run build` — tsc + vite build to dist/
- `npm run check:licenses`, `npm run check:dist` — CI gates
- Playwright end-to-end tests: added during setup (see the build plan).
- Verovio is loaded at runtime from public/vendor/verovio (copied unmodified from node_modules/verovio/dist; LGPL — keep it a separate file).

## Deploy and hub

- Deploy is automatic on push to `main` (`.github/workflows/ci.yml`: checks, build, `wrangler deploy` with the repo secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`). Never deploy by hand. Pull requests get a preview URL.
- After creating, deploying or moving this project: the PM updates `projects.json` (and `vault-notes.json`) in the hub repository.
