import './spike.css';
import { access } from './checks/access';
import { audioClock } from './checks/audioClock';
import { capabilities } from './checks/capabilities';
import { clockHiddenMain, clockHiddenWorker } from './checks/clockHidden';
import { fallingNotes } from './checks/fallingNotes';
import { folder } from './checks/folder';
import { inputTimestamps } from './checks/inputTimestamps';
import { scheduling } from './checks/scheduling';
import { sysex } from './checks/sysex';
import { timers } from './checks/timers';
import { currentAccess, getAccess, getSelection, hasWebMidi, onPortsChanged, requireLoopback, selectedPair, setSelection } from './midi';
import type { Check, CheckOutput, Needs, Row, RunCtx } from './types';
import { parseBrowser } from './browser';

const CHECKS: Check[] = [timers, access, inputTimestamps, scheduling, audioClock, clockHiddenWorker, clockHiddenMain, folder, capabilities, sysex, fallingNotes];
const MIDI_NEEDS: Needs[] = ['midi', 'loopback', 'sysex-loopback'];
const STORE_KEY = 'miditools-spike-results';
const SCHEMA_VERSION = 1;
const ISSUE_URL = 'https://github.com/parrotlife-nl/miditools/issues/8';
// A check that ignores Stop this long is cut off so its timers can't keep running.
const FORCE_STOP_MS = 3000;

type Page = 'plain' | 'isolated';
const page: Page = location.pathname.includes('/isolated') ? 'isolated' : 'plain';
const isolated = self.crossOriginIsolated === true;

// ---------- browser and stored results ----------

const browser = parseBrowser(navigator.userAgent);
const platform =
  (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.platform || 'unknown';

interface StoredCheck {
  status: 'done' | 'stopped' | 'error';
  finished: string;
  seconds: number;
  choice: string | null;
  data: Record<string, unknown> | null;
  rows: Row[];
  error: { name: string; message: string } | null;
}

interface StoredRun {
  page: Page;
  crossOriginIsolated: boolean;
  userAgent: string;
  updated: string;
  checks: Record<string, StoredCheck>;
}

interface Store {
  schemaVersion: number;
  runs: Partial<Record<Page, StoredRun>>;
}

function loadStore(): Store {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null') as Store | null;
    // Results from another schema version are dropped, not converted.
    if (s && s.schemaVersion === SCHEMA_VERSION && s.runs) return s;
  } catch {
    // A damaged entry is replaced by a fresh one.
  }
  return { schemaVersion: SCHEMA_VERSION, runs: {} };
}

let store = loadStore();

function saveCheck(id: string, result: StoredCheck): void {
  store = loadStore(); // the other page variant may have written meanwhile
  const run: StoredRun = store.runs[page] ?? { page, crossOriginIsolated: isolated, userAgent: navigator.userAgent, updated: '', checks: {} };
  run.crossOriginIsolated = isolated;
  run.userAgent = navigator.userAgent;
  run.updated = new Date().toISOString();
  run.checks[id] = result;
  store.runs[page] = run;
  localStorage.setItem(STORE_KEY, JSON.stringify(store));
  renderStoredSummary();
}

function download(): void {
  store = loadStore();
  const other: Page = page === 'plain' ? 'isolated' : 'plain';
  const otherRun = store.runs[other];
  const now = new Date();
  const file = {
    app: 'miditools',
    kind: 'spike-results',
    schemaVersion: SCHEMA_VERSION,
    created: now.toISOString(),
    userAgent: navigator.userAgent,
    browser,
    platform,
    crossOriginIsolated: isolated,
    page,
    results: store.runs[page]?.checks ?? {},
    otherPage: otherRun
      ? { page: other, crossOriginIsolated: otherRun.crossOriginIsolated, userAgent: otherRun.userAgent, updated: otherRun.updated, results: otherRun.checks }
      : null,
  };
  const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `miditools-spike-${browser.name.toLowerCase()}-${page}-${now.toISOString().slice(0, 10)}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- DOM helpers ----------

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<Record<string, string>> = {},
  ...children: (Node | string | null)[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined) continue;
    if (k === 'class') e.className = v;
    else e.setAttribute(k, v);
  }
  for (const c of children) if (c !== null) e.append(c);
  return e;
}

function resultsTable(rows: Row[]): HTMLTableElement {
  return el(
    'table',
    {},
    el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, 'Measurement'), el('th', { scope: 'col' }, 'Result'), el('th', { scope: 'col' }, 'What it means'))),
    el('tbody', {}, ...rows.map((r) => el('tr', {}, el('td', {}, r.label), el('td', { class: 'value' }, r.value), el('td', { class: 'explain' }, r.explain)))),
  );
}

const fmtRemaining = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} left`;
};

const NEEDS_TEXT: Record<Needs, string> = {
  nothing: 'No MIDI needed',
  click: 'Runs on click',
  midi: 'MIDI interface',
  loopback: 'Loopback cable',
  'sysex-loopback': 'Loopback cable + SysEx permission',
};

// ---------- page ----------

const root = document.getElementById('root') as HTMLElement;
const otherHref = page === 'plain' ? './isolated/' : '../';
const storedSummary = el('p', { class: 'dim' });

root.append(
  el(
    'main',
    {},
    el('h1', {}, 'Miditools browser check'),
    el(
      'section',
      { class: 'panel', 'aria-label': 'About this page' },
      el('p', {}, 'This page measures how well this browser handles MIDI timing, files and animation, so Miditools can be built on facts instead of guesses. Nothing is sent anywhere: you download the results at the end.'),
      el('p', {}, el('strong', {}, 'You need: '), 'a MIDI interface with one MIDI cable plugged from its MIDI Out into its own MIDI In (a "loopback"). Unplug any synths or drum machines from it, and close music software (DAW, editors) so the browser can use the ports.'),
      el(
        'ol',
        {},
        el('li', {}, 'Pick your loopback ports below, then press Run on each check from top to bottom. Checks 5 and 6 run for a long time unattended; each check has a quick mode for a first try.'),
        el(
          'li',
          {},
          'Then open the ',
          el('a', { href: otherHref }, page === 'plain' ? 'isolated version' : 'plain version'),
          ' of this page and run the checks there too (at least 1 to 4 and 10). Results from both versions are kept in this browser.',
        ),
        el('li', {}, 'Press "Download results" and attach the file to ', el('a', { href: ISSUE_URL, target: '_blank', rel: 'noopener' }, 'issue #8'), '. Repeat in each browser: Chrome, Edge, Firefox, and Safari (Safari has no MIDI: just checks 1, 7, 8 and 10).'),
      ),
    ),
    el(
      'section',
      { class: 'panel status-strip', 'aria-label': 'This browser' },
      el('div', { class: 'item' }, el('span', { class: 'label' }, 'Browser'), el('span', { class: 'value' }, `${browser.name} ${browser.version.split('.')[0]}`)),
      el('div', { class: 'item' }, el('span', { class: 'label' }, 'Page version'), el('span', { class: 'value' }, page)),
      el(
        'div',
        { class: 'item' },
        el('span', { class: 'label' }, 'Cross-origin isolated'),
        el('span', { class: `value ${isolated ? 'isolated-yes' : 'isolated-no'}`, id: 'coi' }, isolated ? 'YES' : 'NO'),
      ),
      el('a', { href: otherHref }, page === 'plain' ? 'Go to the isolated version' : 'Go to the plain version'),
    ),
  ),
);
const main = root.querySelector('main') as HTMLElement;

// ---------- loopback panel ----------

const inSel = el('select', { 'aria-label': 'MIDI input (from the loopback cable)' });
const outSel = el('select', { 'aria-label': 'MIDI output (into the loopback cable)' });
const findBtn = el('button', { type: 'button' }, 'Find MIDI ports');
const testBtn = el('button', { type: 'button' }, 'Test loopback');
const loopMsg = el('p', { class: 'state', role: 'status' });

function fillPorts(): void {
  const a = currentAccess();
  if (!a) return;
  const sel = getSelection();
  const fill = (s: HTMLSelectElement, ports: MIDIPort[], chosen: string, kind: 'input' | 'output') => {
    s.replaceChildren(el('option', { value: '' }, ports.length ? `Pick the ${kind}…` : `No MIDI ${kind}s found`));
    for (const p of ports) {
      const o = el('option', { value: p.id }, p.name ?? p.id);
      if (p.id === chosen) o.selected = true;
      s.append(o);
    }
  };
  const ins = [...a.inputs.values()];
  const outs = [...a.outputs.values()];
  // With a single interface there is only one sensible choice; save the musician a step.
  if (!sel.input && ins.length === 1) setSelection('input', ins[0].id);
  if (!sel.output && outs.length === 1) setSelection('output', outs[0].id);
  const now = getSelection();
  fill(inSel, ins, now.input, 'input');
  fill(outSel, outs, now.output, 'output');
  loopMsg.textContent = ins.length || outs.length ? `${ins.length} input(s), ${outs.length} output(s) found.` : 'No MIDI ports found. Plug in the interface and press "Find MIDI ports" again.';
}

inSel.addEventListener('change', () => setSelection('input', inSel.value));
outSel.addEventListener('change', () => setSelection('output', outSel.value));
onPortsChanged(fillPorts);
findBtn.addEventListener('click', async () => {
  try {
    await getAccess(false);
    fillPorts();
  } catch (e) {
    loopMsg.textContent = (e as Error).message;
  }
});
testBtn.addEventListener('click', async () => {
  const cleanups: (() => void)[] = [];
  const ctx = { onCleanup: (f: () => void) => cleanups.push(f) } as unknown as RunCtx;
  try {
    const pair = selectedPair(currentAccess() ?? (await getAccess(false)));
    loopMsg.textContent = 'Sending a test note…';
    const rt = await requireLoopback(pair, ctx);
    loopMsg.textContent = `Loopback works: the test note came back after ${rt.toFixed(2)} ms.`;
  } catch (e) {
    loopMsg.textContent = (e as Error).message;
  } finally {
    cleanups.forEach((f) => f());
  }
});

main.append(
  hasWebMidi()
    ? el(
        'section',
        { class: 'panel', 'aria-label': 'Your loopback' },
        el('h2', {}, 'Your loopback'),
        el('p', { class: 'dim' }, 'Choose the input and output of the interface the cable is plugged into. The test notes are silent (channel 16, lowest notes, softest velocity).'),
        el('div', { class: 'row' }, findBtn, el('label', {}, 'Output', outSel), el('label', {}, 'Input', inSel), testBtn),
        loopMsg,
      )
    : el(
        'section',
        { class: 'panel', 'aria-label': 'No Web MIDI' },
        el('h2', {}, 'No Web MIDI in this browser'),
        el('p', {}, 'This browser cannot talk to MIDI devices (Safari and all iPhone and iPad browsers). That is expected: run checks 1, 7, 8 and 10 here and skip the MIDI checks.'),
      ),
);

// ---------- checks ----------

interface CheckUi {
  section: HTMLElement;
  run: HTMLButtonElement;
  stop: HTMLButtonElement;
  choice: HTMLSelectElement | null;
  state: HTMLElement;
  progress: HTMLProgressElement;
  remaining: HTMLElement;
  area: HTMLElement;
  results: HTMLElement;
}

const uis = new Map<string, CheckUi>();
let running: string | null = null;

function unavailableReason(c: Check): string | null {
  if (MIDI_NEEDS.includes(c.needs) && !hasWebMidi()) return 'Needs Web MIDI, which this browser does not have: skip it.';
  const a = c.available?.();
  return a === undefined || a === true ? null : a;
}

function showStored(c: Check): void {
  const ui = uis.get(c.id) as CheckUi;
  const s = store.runs[page]?.checks[c.id];
  ui.results.replaceChildren();
  if (!s) {
    ui.state.textContent = unavailableReason(c) ?? 'Not run yet.';
    return;
  }
  const when = new Date(s.finished).toLocaleTimeString();
  const word = s.status === 'done' ? 'Done' : s.status === 'stopped' ? 'Stopped early' : 'Failed';
  ui.state.textContent = `${word} at ${when}${s.choice ? ` (${s.choice})` : ''}, took ${Math.round(s.seconds)} s. Saved.`;
  if (s.error) ui.results.append(el('p', { class: 'error' }, s.error.message));
  if (s.rows.length) ui.results.append(resultsTable(s.rows));
}

function setButtons(): void {
  for (const c of CHECKS) {
    const ui = uis.get(c.id) as CheckUi;
    const isMe = running === c.id;
    ui.run.disabled = running !== null || unavailableReason(c) !== null;
    ui.run.hidden = isMe;
    ui.stop.hidden = !isMe;
    if (ui.choice) ui.choice.disabled = running !== null;
    ui.section.classList.toggle('running', isMe);
  }
}

function runCheck(c: Check): Promise<void> {
  if (running) return Promise.resolve();
  const ui = uis.get(c.id) as CheckUi;
  const cleanups: (() => void)[] = [];
  const sleepers = new Set<() => void>();
  let stopped = false;
  let finished = false;
  const choiceIdx = ui.choice ? Number(ui.choice.value) : 0;
  const choice = c.choices?.[choiceIdx];
  const ctx: RunCtx = {
    get stopped() {
      return stopped;
    },
    choice: choice?.value ?? 0,
    area: ui.area,
    onCleanup: (fn) => cleanups.push(fn),
    setTimeout: (fn, ms) => {
      const id = window.setTimeout(fn, ms);
      cleanups.push(() => window.clearTimeout(id));
    },
    setInterval: (fn, ms) => {
      const id = window.setInterval(fn, ms);
      cleanups.push(() => window.clearInterval(id));
    },
    sleep: (ms) =>
      new Promise<void>((resolve) => {
        if (stopped) return resolve();
        const wake = () => {
          window.clearTimeout(id);
          sleepers.delete(wake);
          resolve();
        };
        const id = window.setTimeout(wake, ms);
        sleepers.add(wake);
      }),
    status: (t) => {
      ui.state.textContent = t;
    },
    progress: (f, remainingMs) => {
      const frac = Math.min(1, Math.max(0, f));
      ui.progress.value = frac;
      ui.remaining.textContent = remainingMs !== undefined ? fmtRemaining(remainingMs) : '';
      document.title = `${Math.round(frac * 100)}% · ${c.title}`;
    },
  };
  const runCleanups = () => {
    for (const f of cleanups.splice(0)) {
      try {
        f();
      } catch {
        // One failing cleanup must not keep the others (and their timers) alive.
      }
    }
  };
  const t0 = performance.now();
  running = c.id;
  setButtons();
  ui.results.replaceChildren();
  ui.area.replaceChildren(c.hint ? el('p', { class: 'hint' }, c.hint) : '');
  ui.progress.hidden = false;
  ui.progress.value = 0;
  ui.state.textContent = 'Running…';

  let resolveDone: () => void = () => {};
  const done = new Promise<void>((r) => (resolveDone = r));
  const finish = (result: StoredCheck) => {
    if (finished) return;
    finished = true;
    runCleanups();
    saveCheck(c.id, result);
    running = null;
    ui.progress.hidden = true;
    ui.remaining.textContent = '';
    ui.area.replaceChildren();
    document.title = originalTitle;
    stopHandlers.delete(c.id);
    setButtons();
    showStored(c);
    resolveDone();
  };
  const base = () => ({ finished: new Date().toISOString(), seconds: (performance.now() - t0) / 1000, choice: choice?.label ?? null });

  stopHandlers.set(c.id, () => {
    stopped = true;
    ui.state.textContent = 'Stopping…';
    [...sleepers].forEach((w) => w());
    window.setTimeout(() => finish({ status: 'stopped', ...base(), data: null, rows: [], error: { name: 'Stopped', message: 'Stopped before it could finish; no results.' } }), FORCE_STOP_MS);
  });

  // Called without awaiting anything first, so pickers and permission prompts still count as a direct click.
  let p: Promise<CheckOutput>;
  try {
    p = c.run(ctx);
  } catch (e) {
    p = Promise.reject(e);
  }
  p.then(
    (out) => finish({ status: stopped ? 'stopped' : 'done', ...base(), data: out.data, rows: out.rows, error: null }),
    (e: unknown) => {
      const err = e instanceof Error ? { name: e.name, message: e.message } : { name: 'Error', message: String(e) };
      finish({ status: stopped ? 'stopped' : 'error', ...base(), data: null, rows: [], error: err });
    },
  );
  return done;
}

const stopHandlers = new Map<string, () => void>();
const originalTitle = document.title;

const list = el('section', { 'aria-label': 'Checks' });
for (const c of CHECKS) {
  const run = el('button', { type: 'button' }, 'Run');
  const stop = el('button', { type: 'button', class: 'stop' }, 'Stop');
  stop.hidden = true;
  const choice = c.choices
    ? el('select', { 'aria-label': `How long: ${c.title}` }, ...c.choices.map((d, i) => el('option', { value: String(i) }, d.label)))
    : null;
  const state = el('p', { class: 'state', role: 'status' });
  const progress = el('progress', { max: '1', 'aria-label': `Progress: ${c.title}` });
  progress.hidden = true;
  const remaining = el('span', { class: 'state num' });
  const area = el('div');
  const results = el('div');
  const section = el(
    'article',
    { class: 'check', id: `check-${c.id}` },
    el('div', { class: 'check-head' }, el('span', { class: 'check-num' }, c.num), el('h2', {}, c.title), el('span', { class: 'needs' }, NEEDS_TEXT[c.needs])),
    el('p', { class: 'dim' }, c.about),
    el('div', { class: 'row' }, choice, run, stop, remaining),
    progress,
    state,
    area,
    results,
  );
  run.addEventListener('click', () => void runCheck(c));
  stop.addEventListener('click', () => stopHandlers.get(c.id)?.());
  uis.set(c.id, { section, run, stop, choice, state, progress, remaining, area, results });
  list.append(section);
}
main.append(list);

// ---------- download ----------

const dlBtn = el('button', { type: 'button', class: 'big' }, 'Download results');
const clearBtn = el('button', { type: 'button' }, 'Clear saved results');
dlBtn.addEventListener('click', download);
clearBtn.addEventListener('click', () => {
  if (!confirm('Delete the saved results of both page versions in this browser?')) return;
  localStorage.removeItem(STORE_KEY);
  store = loadStore();
  CHECKS.forEach(showStored);
  renderStoredSummary();
});
main.append(
  el(
    'section',
    { class: 'panel', 'aria-label': 'Download' },
    el('h2', {}, 'Results'),
    el('p', {}, 'One file with everything run in this browser, on both page versions. Attach it to ', el('a', { href: ISSUE_URL, target: '_blank', rel: 'noopener' }, 'issue #8'), '.'),
    storedSummary,
    el('div', { class: 'row' }, dlBtn, clearBtn),
  ),
);

function renderStoredSummary(): void {
  const count = (p: Page) => Object.keys(store.runs[p]?.checks ?? {}).length;
  storedSummary.textContent = `Saved so far: ${count('plain')} check(s) on the plain page, ${count('isolated')} on the isolated page.`;
}

// Leaving mid-run would orphan scheduled MIDI; ask first.
window.addEventListener('beforeunload', (e) => {
  if (running) e.preventDefault();
});

CHECKS.forEach(showStored);
setButtons();
renderStoredSummary();
if (currentAccess()) fillPorts();
// Ask for ports silently when MIDI permission was already given, so the selects are filled on reload.
if (hasWebMidi() && navigator.permissions) {
  navigator.permissions
    .query({ name: 'midi' } as unknown as PermissionDescriptor)
    .then((s) => {
      if (s.state === 'granted') return getAccess(false).then(fillPorts);
    })
    .catch(() => {});
}

(async () => {
  for (const c of CHECKS.filter((x) => x.auto)) await runCheck(c);
})();
