# Miditools — Build plan

Dec 11, 2026 · Build baseline

*How Miditools is built: by Claude Code sessions, one per workstream, coordinated by a PM session, without anyone in the loop during development. What to build is in* Miditools — Core and conventions *and the tool proposals; this document covers who builds what, in which order, and how the sessions work together. Status is never kept here: it lives in the workstream issues.*

## 1. Sessions and workstreams

| Session | Owns | Starts |
| --- | --- | --- |
| **PM** | Issues and labels, merging pull requests, `docs/` and `CLAUDE.md`, the shared contracts (Core spec), the hub repository, keeping every session busy | Setup |
| **Core** | `packages/` (`core`, `notation`, `ui`), `profiles/`, CI, build and deploy config, the spike page, the foundation refactor including moving Score to `apps/score` | Setup |
| **Analyzer**, **Timing**, **Toolbox** | `apps/analyzer`, `apps/timing`, `apps/toolbox` | Wave 1, after the foundation |
| **Practice**, **Profiles**, **Score** (phases 2–3) | `apps/practice`, `apps/profiles`, `apps/score` | Wave 2 |
| **Librarian** | `apps/librarian` | Wave 3 (needs the SysEx sandbox from Profiles) |

- At most **five sessions at once**: PM, Core and three tool sessions. When a tool session finishes, the PM starts the next one from the waves above.
- Wave order is a default, not a rule: the PM may move a tool forward when its dependencies are ready (Practice needs `notation` stable; Profiles needs the profile API; Librarian needs Profiles' SysEx sandbox).
- After the foundation, Core keeps running: it serves package requests from the tool sessions and owns every shared change.

## 2. How the sessions work together

- **One issue per workstream**, labelled `workstream`. It holds the plan (short), progress, decisions with their reasons, and messages. Issues are split only when several sessions must work on one thing; that thing then belongs in a package and goes under the Core issue.
- **The PM starts the sessions:** Core at setup, and each tool session when its wave begins, with the kickoff prompt (§5). Sessions are named after their workstream (`miditools-pm`, `miditools-core`, `miditools-analyzer`, …) so they can find each other.
- **Two channels:**
  - *Direct session messages* (Claude Code can list the sessions on this machine and message them) for quick pings: "To core: Analyzer needs the clock API", "To pm: PR #12 is ready". They are not a record.
  - *Issue comments* starting with `To <workstream>:` for everything that must last: decisions, interface agreements, status. A session that settles something through a direct message writes the outcome in its issue, so a fresh session can continue from the issue alone.
- **Sessions report to the PM** with a direct message when they open a pull request, finish a milestone, need something from another workstream, or are blocked; they don't wait to be asked.
- **One wake-up:** only the PM has a recurring scheduled task, every hour (plus a 15-minute usage check while a limit is above 90 %, see Usage limits). On each wake-up it reads every workstream issue, answers questions, settles interface questions, merges pull requests that are ready, messages any session that is stalled (no activity for three hours), has an open question, or must merge `main` after a merge, and starts the next tool when a slot frees.
- **Usage limits:** the PM reads the plan's usage on each wake-up, and every 15 minutes once a limit is above 90 %. At 98 % of the 5-hour or weekly limit it sends every session "To all: usage stop", schedules a one-shot wake-up in its own session for 5 minutes after the reset, and stops itself; when that fires it sends "To all: usage restart". Sessions that see 98 % between checks stop on their own (rules in `CLAUDE.md`, Usage limits).
- **Fallback:** a session that doesn't answer a message (closed, crashed, out of context) is started again by the PM with its kickoff prompt; its issue holds everything needed to continue.
- **Shared contracts:** a change to the Core spec, a `packages/` interface, a file format or a threshold is proposed in the Core issue. The PM decides and updates the Core spec; Core implements; the PM tells the affected sessions.
- **Merging:** only the PM merges, with squash, after CI is green, the PR preview has been smoke-tested, and an independent review subagent has approved on the PR.
- **Labels:** `workstream`, `blocked`, `needs-the-boss`.

## 3. Phases

**0. Setup** (PM and Core, The Boss available). The checklist in §4. Core builds the spike page first, so the spike can run while The Boss is still around.

**1. Foundation** (Core). Core spec §11, step 1: rename, restructure into `packages/` and `apps/`, add the scheduler, simulated ports, precision self-test, statistics and verdict tables, profile API with General MIDI and the author's devices, grand staff, and the test fixtures in the shared convention. Acceptance: Score works as before at `/score`, all existing tests pass, Playwright covers Score's main flow, and production deploys from the new layout.

**2. Shared spike** (Core). The spike page at `/spike` runs the checks in Core spec §10 and exports the results as a file. The Boss runs it once per browser with the loopback cable connected and attaches the file to the Core issue. The results go into the Core spec (cross-origin isolation, thresholds, folder access). Tools don't wait for the spike: they start on the defaults in the Core spec and adjust when the results land.

**3. Tools** in waves (§1). Each tool session follows its proposal and the "Done" rules in `CLAUDE.md`.

**4. Real-gear tests** (The Boss, at the end). Each finished tool posts a checklist in its issue. The tests never block other work; findings become comments and are fixed in a follow-up.

## 4. Setup checklist

Done once by the PM and Core, with The Boss logged in to GitHub and Cloudflare in the browser.

- [ ] Rename the repository `midiscore` → `miditools`; update the local remote and every reference to the old name.
- [ ] Cloudflare: Worker `miditools`, custom domain `miditools.parrotlife.nl`; remove the old `midiscore` Worker and its `midiscore.parrotlife.nl` domain (no redirect); an API token limited to deploying Workers on this account; update the repository secrets.
- [ ] Branch protection on `main`: CI checks required, no force push, squash merge and auto-merge allowed.
- [ ] Labels and one issue per workstream (PM, Core, and the tools of wave 1; later waves when they start).
- [ ] `.claude/settings.json`: allow npm, npx, node, git, gh and Playwright; deny `wrangler deploy`, pushes to `main` and force pushes. Automatic approvals on in every session.
- [ ] Playwright with Chromium, `npm run test:e2e`, run in CI.
- [ ] PR previews: `wrangler versions upload` in CI for pull requests, with the preview URL posted on the PR.
- [ ] Test fixtures from the MIDI renderer in `tests/fixtures/`, checked against the convention in Core spec §5.5.
- [ ] The PM session started by hand with its kickoff prompt and its hourly wake-up; the PM starts the other sessions itself. Remote control on.
- [ ] Hub repository: `projects.json` updated.

## 5. Prompts

**PM kickoff:** "You are the PM session of Miditools. Read `CLAUDE.md` and `docs/Miditools — Build plan.md`. Your issue is #N. Start the Core session, run the setup checklist with it, create the workstream issues, start the tool sessions wave by wave, and keep every session busy as described in the build plan."

**Workstream kickoff:** "You are the <workstream> session of Miditools. Your issue is #N. Read `CLAUDE.md`, the Core spec and `docs/<Tool> — Proposal.md` (only the sections you need). Create your worktree, post a short plan in your issue, then build with subagents. Message the PM session when you open a pull request, finish a milestone or are blocked."

**PM wake-up** (hourly scheduled task): "Wake-up: read every workstream issue and open pull request, merge what is ready, answer questions, message stalled sessions, and start the next tool if a slot is free."
