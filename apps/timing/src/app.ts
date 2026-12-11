/**
 * Timing: the page. Top bar (setup, ports, precision), test list, run panel and report card (Timing §5).
 * Runners do the measuring (src/runners); this file wires ports, settings and storage to them and draws the states.
 */
import { measureTimestampResolution } from '@miditools/core';
import { h, select } from '@miditools/ui';
import { plannedDuration, RUNNERS } from './runners/index';
import type { Progress, RunHandle } from './runners/api';
import { AcceleratedClock, performanceClock } from './sim/clock';
import { createSimulatedRig, type SimulatedRig } from './sim/rig';
import type { MidiInputPort, MidiOutputPort, TimerClock } from './sim/types';
import { requestPorts } from './sim/webmidi';
import * as store from './store/index';
import type { RunSummary } from './store/index';
import type { Floor, Length, Run, RunPorts, Setup, TestId, TestSettings } from './types';
import { Chart } from './ui/chart';
import { browserName, clockTime, count, durationText, floorBadge, floorText, osName, testInfo, TESTS, VERDICT_WORDS } from './ui/format';
import { reportCard } from './ui/report';
import { DEVICE_HINTS, DEVICE_HINTS_NOTE, HIDDEN_STATE, PORT_STATES, RUN_STATES, type PortProblem, type StateMessage } from './ui/states';
import { wiringDiagram } from './ui/wiring';

type MidiStatus = 'idle' | 'requesting' | 'unsupported' | 'denied' | 'ready';

interface Running {
  test: TestId;
  handle: RunHandle;
  settings: TestSettings;
  ports: RunPorts;
  floor: Floor;
  started: Date;
  hidden: boolean;
  progress?: Progress;
  live: { time: HTMLElement; samples: HTMLElement; bar: HTMLProgressElement; state: HTMLElement; numbers: HTMLElement; hidden: HTMLElement; chart: Chart };
}

const DEFAULTS: TestSettings = { length: 'default', bpm: 120, noteEvery: '16th', tempoStep: false, loadPerSecond: 0, driftClock: 'timing', driftSplit: 'ports' };

/** Which ports a test needs; optional ports improve the result when given. */
function needs(test: TestId, s: TestSettings): { input: boolean; output: boolean | 'optional'; inputB: boolean } {
  switch (test) {
    case 'self-test':
      return { input: true, output: 'optional', inputB: false };
    case 'clock-stability':
      return { input: true, output: false, inputB: false };
    case 'clock-follow':
    case 'round-trip':
    case 'own-clock':
      return { input: true, output: true, inputB: false };
    case 'drift':
      return { input: true, output: s.driftClock === 'timing', inputB: s.driftSplit !== 'channels' };
  }
}

const isBusyError = (e: unknown) => e instanceof Error && (e.name === 'InvalidAccessError' || /busy|in use|already open|InvalidAccess/i.test(e.message));

export class App {
  private els!: { top: HTMLElement; tests: HTMLElement; panel: HTMLElement; report: HTMLElement; status: HTMLElement };

  setups: Setup[] = [];
  setup!: Setup;
  runIndex: RunSummary[] = [];
  test: TestId = 'self-test';
  settings: Record<TestId, TestSettings> = {
    'self-test': { ...DEFAULTS, length: 'quick' },
    'clock-stability': { ...DEFAULTS, bpm: undefined },
    'clock-follow': { ...DEFAULTS },
    'round-trip': { ...DEFAULTS },
    drift: { ...DEFAULTS },
    'own-clock': { ...DEFAULTS },
  };
  /** Chosen port ids. */
  sel: { input?: string; output?: string; inputB?: string } = {};

  private simClock: TimerClock;
  private rig: SimulatedRig;
  private simInputs: MidiInputPort[];
  private simOutputs: MidiOutputPort[];
  hwInputs: MidiInputPort[] = [];
  hwOutputs: MidiOutputPort[] = [];
  midiStatus: MidiStatus = 'idle';
  private midiError?: string;

  /** Load-time timestamp resolution; the setup's self-test result replaces it. */
  floor?: Floor;
  running: Running | null = null;
  /** The run shown in the report card. */
  shown: Run | null = null;
  private runCache = new Map<string, Run>();
  private problem: PortProblem | null = null;
  private notice: string | null = null;
  /** Storage refused (private mode or another format version): keep working in memory, never overwrite. */
  private storageOff = false;
  private message = '';

  constructor() {
    // Simulated ports run on an accelerated clock; ?simspeed=N speeds runs up for end-to-end tests.
    const speed = Number(new URLSearchParams(location.search).get('simspeed')) || 1;
    this.simClock = new AcceleratedClock(speed);
    const rig = createSimulatedRig(this.simClock);
    this.rig = rig;
    this.simInputs = rig.inputs;
    this.simOutputs = rig.outputs;
  }

  async init(root: HTMLElement): Promise<void> {
    this.els = {
      top: h('header', { id: 'top', class: 'top' }),
      tests: h('nav', { id: 'tests', 'aria-label': 'Tests' }),
      panel: h('main', { id: 'panel' }),
      report: h('aside', { id: 'report', 'aria-label': 'Report' }),
      status: h('footer', { id: 'status' }),
    };
    root.append(h('div', { id: 'app' }, this.els.top, this.els.tests, this.els.panel, this.els.report, this.els.status));

    await this.loadStore();
    this.render();

    // Quietly, after the first paint: the floor shown until a self-test has run.
    setTimeout(() => {
      try {
        this.floor = { inputMs: measureTimestampResolution({ browser: browserName() }).floorMs };
      } catch {
        this.floor = { inputMs: 1 };
      }
      this.renderTop();
    }, 50);

    document.addEventListener('keydown', (e) => this.onKey(e));
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && this.running) {
        this.running.hidden = true;
        this.running.live.hidden.replaceChildren(this.stateBox(HIDDEN_STATE, 'warn'));
      }
    });
    window.addEventListener('resize', () => this.redrawCharts());

    // Ask for Web MIDI without a prompt only when permission was already given; never wait for it.
    if (!('requestMIDIAccess' in navigator)) this.midiStatus = 'unsupported';
    else void navigator.permissions?.query({ name: 'midi' as PermissionName }).then(
        (p) => {
          if (p.state === 'granted') void this.useMidi();
        },
        () => undefined,
      );
    this.renderPanel();
  }

  // ---------------------------------------------------------------- storage

  private async loadStore(): Promise<void> {
    try {
      this.setups = await store.loadSetups();
      const current = await store.loadCurrentSetupId();
      this.setup = this.setups.find((s) => s.id === current) ?? this.setups[0]!;
    } catch (e) {
      this.storageOff = true;
      this.notice =
        e instanceof store.StoreVersionError
          ? `${e.message} Nothing is saved until that data is removed; results stay until you close the tab.`
          : 'This browser does not allow saving here (private window?). Results stay until you close the tab.';
      this.setups = [];
    }
    if (!this.setup) {
      this.setup = this.newSetup('My setup');
      this.setups.push(this.setup);
      void this.saveSetups();
    }
    this.sel = { input: this.setup.ports.input?.id, output: this.setup.ports.output?.id, inputB: this.setup.ports.inputB?.id };
    await this.loadRuns();
  }

  private async loadRuns(): Promise<void> {
    this.runIndex = [];
    if (this.storageOff) return;
    try {
      this.runIndex = await store.loadRunIndex(this.setup.id);
    } catch (e) {
      this.notice = e instanceof Error ? e.message : String(e);
    }
  }

  private newSetup(name: string): Setup {
    return { id: store.newId(), name, description: '', ports: {}, browser: browserName(), os: osName(), created: new Date().toISOString() };
  }

  private async saveSetups(): Promise<void> {
    if (this.storageOff) return;
    try {
      await store.saveSetups(this.setups);
      await store.saveCurrentSetupId(this.setup.id);
    } catch {
      this.storageOff = true;
      this.notice = 'Saving failed (storage full or not allowed). Results stay until you close the tab.';
      this.renderPanel();
    }
  }

  // ---------------------------------------------------------------- ports

  get inputs(): MidiInputPort[] {
    return [...this.hwInputs, ...this.simInputs];
  }
  get outputs(): MidiOutputPort[] {
    return [...this.hwOutputs, ...this.simOutputs];
  }

  /** Request Web MIDI (shows the browser's permission prompt the first time). */
  async useMidi(): Promise<void> {
    this.midiStatus = 'requesting';
    this.renderTop();
    const r = await requestPorts();
    this.midiStatus = r.status.state;
    this.midiError = r.status.state === 'ready' ? undefined : r.status.error;
    this.hwInputs = r.inputs;
    this.hwOutputs = r.outputs;
    // Plugging and unplugging updates the port lists; a running test keeps its ports and reports what it sees.
    r.onStateChange(() => {
      this.hwInputs = r.inputs;
      this.hwOutputs = r.outputs;
      if (!this.running) this.render();
    });
    this.render();
  }

  private portName(id: string | undefined, list: { id: string; name: string }[]): string | undefined {
    return list.find((p) => p.id === id)?.name;
  }

  private choosePort(which: 'input' | 'output' | 'inputB', id: string): void {
    this.sel[which] = id || undefined;
    const list = which === 'output' ? this.outputs : this.inputs;
    const p = list.find((x) => x.id === id);
    if (p) this.setup.ports[which] = { id: p.id, name: p.name };
    else delete this.setup.ports[which];
    this.problem = null;
    void this.saveSetups();
    this.renderPanel();
  }

  // ---------------------------------------------------------------- render

  render(): void {
    this.keepFocus(() => {
      this.renderTop();
      this.renderTests();
      this.renderPanel();
      void this.renderReport();
      this.renderStatus();
    });
  }

  /** Re-rendering replaces controls; put focus back on the control with the same id. */
  private keepFocus(fn: () => void): void {
    const id = (document.activeElement as HTMLElement | null)?.id;
    fn();
    if (id) document.getElementById(id)?.focus();
  }

  private portSelect(id: string, which: 'input' | 'output' | 'inputB', ports: { id: string; name: string; kind: string }[], label: string): HTMLElement {
    const hw = ports.filter((p) => p.kind !== 'simulated');
    const sim = ports.filter((p) => p.kind === 'simulated');
    const s = h(
      'select',
      { id, disabled: !!this.running },
      h('option', { value: '' }, 'Choose…'),
      hw.length ? h('optgroup', { label: 'MIDI devices' }, ...hw.map((p) => h('option', { value: p.id }, p.name))) : null,
      h('optgroup', { label: 'Simulated (no hardware)' }, ...sim.map((p) => h('option', { value: p.id }, p.name))),
    );
    s.value = ports.some((p) => p.id === this.sel[which]) ? this.sel[which]! : '';
    s.addEventListener('change', () => this.choosePort(which, s.value));
    return h('div', { class: 'field' }, h('label', { for: id }, label), s);
  }

  renderTop(): void {
    const s = this.settings[this.test];
    const need = needs(this.test, s);
    const setupSel = select(
      this.setups.map((x) => [x.id, x.name]),
      this.setup.id,
      (id) => void this.switchSetup(id),
      { id: 'setup-pick', 'aria-label': 'Setup', disabled: !!this.running },
    );
    const name = h('input', { id: 'setup-name', type: 'text', value: this.setup.name, 'aria-label': 'Setup name', class: 'setup-name', disabled: !!this.running });
    name.addEventListener('change', () => {
      this.setup.name = name.value.trim() || 'Untitled setup';
      void this.saveSetups();
      this.keepFocus(() => this.renderTop());
    });

    const midiBtn =
      this.midiStatus === 'unsupported'
        ? h('span', { class: 'badge', title: PORT_STATES.unsupported.checks[0] }, 'No Web MIDI here')
        : this.midiStatus === 'ready'
          ? null
          : h('button', { id: 'use-midi', class: 'btn', type: 'button', disabled: this.midiStatus === 'requesting', onclick: () => void this.useMidi() }, this.midiStatus === 'requesting' ? 'Asking…' : 'Use MIDI devices');

    const f = this.setup.floor ?? this.floor;
    const badge = h(
      'span',
      { id: 'precision', class: 'badge num', title: this.setup.floor ? 'Precision floor from this setup’s self-test' : 'Timestamp resolution of this browser; run the self-test for the full result' },
      h('span', { class: 'lbl' }, 'Precision '),
      floorBadge(f),
    );

    this.els.top.replaceChildren(
      h('a', { class: 'brand', href: '/' }, 'Miditools'),
      h('h1', { class: 'tool' }, 'Timing'),
      h('div', { class: 'sep' }),
      h('div', { class: 'field' }, h('label', { for: 'setup-pick' }, 'Setup'), setupSel, name, h('button', { id: 'setup-new', class: 'btn', type: 'button', disabled: !!this.running, onclick: () => void this.createSetup() }, 'New')),
      h('div', { class: 'sep' }),
      this.portSelect('port-in', 'input', this.inputs, need.inputB ? 'Input A' : 'Input'),
      need.inputB ? this.portSelect('port-in-b', 'inputB', this.inputs, 'Input B') : '',
      this.portSelect('port-out', 'output', this.outputs, 'Output'),
      midiBtn ?? '',
      h('div', { class: 'spacer' }),
      badge,
    );
  }

  private async createSetup(): Promise<void> {
    const s = this.newSetup(`Setup ${this.setups.length + 1}`);
    s.ports = { ...this.setup.ports };
    this.setups.push(s);
    this.setup = s;
    this.runIndex = [];
    this.shown = null;
    await this.saveSetups();
    this.render();
    // A new setup wants a name.
    const name = document.getElementById('setup-name') as HTMLInputElement | null;
    name?.focus();
    name?.select();
  }

  private async switchSetup(id: string): Promise<void> {
    const s = this.setups.find((x) => x.id === id);
    if (!s) return;
    this.setup = s;
    this.sel = { input: s.ports.input?.id, output: s.ports.output?.id, inputB: s.ports.inputB?.id };
    this.shown = null;
    await this.loadRuns();
    void this.saveSetups();
    this.render();
  }

  renderTests(): void {
    const last = store.lastPerTest(this.runIndex);
    this.els.tests.replaceChildren(
      h('h2', { class: 'sr-only' }, 'Tests'),
      h(
        'ul',
        { class: 'testlist' },
        ...TESTS.map((t) => {
          const r = last[t.id];
          let status = 'not run';
          if (r) {
            if (t.id === 'self-test') status = this.setup.floor ? floorText(this.setup.floor.inputMs) : 'done';
            else status = r.verdict ? VERDICT_WORDS[r.verdict] : 'done';
            if (r.hiddenDuringRun) status += ' (invalid)';
          }
          return h(
            'li',
            {},
            h(
              'button',
              {
                id: `test-${t.id}`,
                type: 'button',
                class: `testbtn${t.id === this.test ? ' on' : ''}`,
                'aria-current': t.id === this.test ? 'true' : undefined,
                disabled: !!this.running && t.id !== this.test,
                onclick: () => this.chooseTest(t.id),
              },
              h('span', { class: 'tname' }, t.name),
              h('span', { class: `tverdict${r ? '' : ' dim'}`, 'data-verdict': t.id === 'self-test' ? '' : (r?.verdict ?? '') }, status),
            ),
          );
        }),
      ),
    );
  }

  chooseTest(id: TestId): void {
    if (this.running) return;
    this.test = id;
    this.problem = null;
    if (this.shown?.test !== id) this.shown = null;
    this.render();
  }

  private stateBox(m: StateMessage, cls = ''): HTMLElement {
    return h('div', { class: `state ${cls}`, role: 'status' }, h('p', { class: 'state-title' }, m.title), h('ul', {}, ...m.checks.map((c) => h('li', {}, c))));
  }

  renderPanel(): void {
    if (this.running) return; // the live view updates itself
    const info = testInfo(this.test);
    const s = this.settings[this.test];
    const states: HTMLElement[] = [];
    if (this.notice) states.push(h('div', { class: 'notice', role: 'note' }, this.notice));
    if (this.problem) states.push(this.stateBox(PORT_STATES[this.problem], 'warn'));
    if (this.midiStatus === 'unsupported') states.push(this.stateBox(PORT_STATES.unsupported));
    if (this.midiStatus === 'denied') states.push(this.stateBox({ ...PORT_STATES.denied, checks: [...PORT_STATES.denied.checks, ...(this.midiError ? [this.midiError] : [])] }));
    if (this.midiStatus === 'ready' && this.hwInputs.length === 0 && this.hwOutputs.length === 0) states.push(this.stateBox(PORT_STATES['no-devices']));

    const planned = plannedDuration(this.test, s);
    const ports = { input: this.portName(this.sel.input, this.inputs), output: this.portName(this.sel.output, this.outputs), inputB: this.portName(this.sel.inputB, this.inputs) };

    this.els.panel.replaceChildren(
      h('h2', {}, info.name),
      h('p', { class: 'dim question' }, info.question),
      ...states,
      h('h3', {}, 'Wiring'),
      wiringDiagram(this.test, s, ports),
      h('h3', {}, 'Device hints'),
      h('p', {}, DEVICE_HINTS[this.test]),
      h('p', { class: 'dim small' }, DEVICE_HINTS_NOTE),
      h('h3', {}, 'Settings'),
      this.settingsForm(),
      h(
        'div',
        { class: 'startrow' },
        h('button', { id: 'start', class: 'btn primary big', type: 'button', onclick: () => this.start() }, 'Start'),
        h('span', { class: 'dim' }, `about ${durationText(planned)}`),
        h('span', { class: 'dim small' }, h('kbd', {}, 'Space'), ' starts and stops'),
      ),
    );
  }

  private settingsForm(): HTMLElement {
    const t = this.test;
    const s = this.settings[t];
    const set = (patch: Partial<TestSettings>, rerenderTop = false) => {
      Object.assign(s, patch);
      this.keepFocus(() => {
        if (rerenderTop) this.renderTop();
        this.renderPanel();
      });
    };
    const row = (id: string, label: string, control: HTMLElement) => h('div', { class: 'kv' }, h('label', { for: id }, label), control);
    const lengthLabel = (l: Length) => `${l[0]!.toUpperCase()}${l.slice(1)} (${durationText(plannedDuration(t, { ...s, length: l }))})`;
    // The self-test has one fixed length.
    const rows: HTMLElement[] =
      t === 'self-test'
        ? []
        : [row('set-length', 'Length', select((['quick', 'default', 'long'] as Length[]).map((l) => [l, lengthLabel(l)]), s.length, (v) => set({ length: v as Length }), { id: 'set-length' }))];

    if (t === 'clock-stability' || t === 'clock-follow' || t === 'drift' || t === 'own-clock') {
      const optional = t === 'clock-stability';
      const bpm = h('input', { id: 'set-bpm', type: 'number', min: 20, max: 300, step: 'any', value: s.bpm ?? '', placeholder: optional ? 'optional' : '', class: 'num' });
      bpm.addEventListener('change', () => {
        const v = Number(bpm.value);
        s.bpm = bpm.value === '' || !(v > 0) ? (optional ? undefined : 120) : Math.min(300, Math.max(20, v));
        if (!optional && bpm.value !== String(s.bpm)) bpm.value = String(s.bpm);
      });
      rows.push(row('set-bpm', optional ? 'Tempo set on the device (BPM)' : 'Tempo Timing sends (BPM)', bpm));
    }
    if (t === 'clock-follow') {
      rows.push(row('set-note', 'Device plays a note every', select([['16th', '16th'], ['beat', 'beat']], s.noteEvery ?? '16th', (v) => set({ noteEvery: v as '16th' | 'beat' }), { id: 'set-note' })));
      const step = h('input', { id: 'set-step', type: 'checkbox', checked: !!s.tempoStep });
      step.addEventListener('change', () => (s.tempoStep = step.checked));
      rows.push(row('set-step', 'Tempo step 120 → 125 BPM halfway', step));
    }
    if (t === 'round-trip') {
      const loads: [string, string][] = [['0', 'Off'], ['100', '100 per second'], ['250', '250 per second'], ['500', '500 per second'], ['1000', '1,000 per second']];
      rows.push(row('set-load', 'CC load alongside', select(loads, String(s.loadPerSecond ?? 0), (v) => set({ loadPerSecond: Number(v) }), { id: 'set-load' })));
    }
    if (t === 'drift') {
      rows.push(
        row(
          'set-drift-clock',
          'Clock',
          select(
            [['timing', 'Timing sends the clock'], ['device-a', 'Device A is the master'], ['free-run', 'No clock (free run)']],
            s.driftClock ?? 'timing',
            (v) => set({ driftClock: v as TestSettings['driftClock'] }),
            { id: 'set-drift-clock' },
          ),
        ),
        row(
          'set-drift-split',
          'Device B arrives',
          select(
            [['ports', 'on its own input port'], ['channels', 'on input A, another channel']],
            s.driftSplit ?? 'ports',
            (v) => set({ driftSplit: v as TestSettings['driftSplit'] }, true),
            { id: 'set-drift-split' },
          ),
        ),
      );
    }
    return rows.length ? h('div', { class: 'settings' }, ...rows) : h('p', { class: 'dim' }, 'No settings: the self-test always runs the same way.');
  }

  // ---------------------------------------------------------------- running

  private onKey(e: KeyboardEvent): void {
    if (e.key !== ' ' || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    // Space keeps its own meaning in fields and on buttons (it presses the focused button).
    if (t && t.closest('input, select, textarea, button, summary, a, [contenteditable]')) return;
    e.preventDefault();
    if (this.running) this.stop();
    else this.start();
  }

  stop(): void {
    this.running?.handle.stop();
  }

  start(): void {
    if (this.running) return;
    const test = this.test;
    const settings = { ...this.settings[test] };
    const need = needs(test, settings);
    const input = this.inputs.find((p) => p.id === this.sel.input);
    const output = this.outputs.find((p) => p.id === this.sel.output);
    const inputB = this.inputs.find((p) => p.id === this.sel.inputB);
    const missing = (need.input && !input) || (need.output === true && !output) || (need.inputB && !inputB);
    const used = [need.input ? input : undefined, need.output ? output : undefined, need.inputB ? inputB : undefined].filter(
      (p): p is MidiInputPort | MidiOutputPort => !!p,
    );
    this.problem = missing ? 'missing-port' : new Set(used.map((p) => p.kind === 'simulated')).size > 1 ? 'mixed-ports' : null;
    if (this.problem) {
      this.renderPanel();
      return;
    }
    const simulated = used.every((p) => p.kind === 'simulated');
    const clock = simulated ? this.simClock : performanceClock;
    // Simulated devices are set up for the run the way a user sets up real ones (follower grid, drift clock).
    if (simulated) this.rig.configure(settings);
    const floor: Floor = this.setup.floor ?? this.floor ?? { inputMs: 1 };
    const ports: RunPorts = {};
    if (need.input && input) ports.input = { id: input.id, name: input.name };
    if (need.output && output) ports.output = { id: output.id, name: output.name };
    if (need.inputB && inputB) ports.inputB = { id: inputB.id, name: inputB.name };

    let handle: RunHandle;
    try {
      handle = RUNNERS[test]({
        clock,
        settings,
        input: need.input ? input : undefined,
        output: need.output ? output : undefined,
        inputB: need.inputB ? inputB : undefined,
        floor,
        onProgress: (p) => this.onProgress(p),
      });
    } catch (e) {
      this.fail(e);
      return;
    }

    const live = this.renderRunning(test, plannedDuration(test, settings));
    this.running = { test, handle, settings, ports, floor, started: new Date(), hidden: document.visibilityState === 'hidden', live };
    if (this.running.hidden) live.hidden.replaceChildren(this.stateBox(HIDDEN_STATE, 'warn'));
    this.message = `Running ${testInfo(test).name}`;
    this.renderTop();
    this.renderTests();
    this.renderStatus();
    (document.getElementById('stop') as HTMLButtonElement | null)?.focus();
    handle.done.then(
      (outcome) => void this.finish(outcome),
      (e) => {
        this.running = null;
        this.fail(e);
      },
    );
  }

  private fail(e: unknown): void {
    if (isBusyError(e)) this.problem = 'port-busy';
    else this.notice = `The run failed: ${e instanceof Error ? e.message : String(e)}`;
    this.render();
  }

  private renderRunning(test: TestId, totalMs: number): Running['live'] {
    const info = testInfo(test);
    const live: Running['live'] = {
      time: h('span', { class: 'num big-num' }, `0:00 / ${clockTime(totalMs)}`),
      samples: h('span', { class: 'num' }, '0'),
      bar: h('progress', { max: totalMs, value: 0, 'aria-label': 'Progress' }),
      state: h('div', { 'aria-live': 'polite' }),
      numbers: h('dl', { class: 'livenums' }),
      hidden: h('div', { 'aria-live': 'polite' }),
      chart: new Chart(`${info.name}: live chart`),
    };
    this.els.panel.replaceChildren(
      h('h2', {}, `Running: ${info.name}`),
      h('div', { class: 'runline' }, live.time, h('span', { class: 'dim' }, 'samples'), live.samples),
      live.bar,
      live.hidden,
      live.state,
      live.numbers,
      live.chart.canvas,
      h(
        'div',
        { class: 'startrow' },
        h('button', { id: 'stop', class: 'btn primary big', type: 'button', onclick: () => this.stop() }, 'Stop'),
        h('span', { class: 'dim small' }, 'Stopping early marks the run short.'),
      ),
      h('p', { class: 'dim small' }, 'Keep this tab visible: background tabs are throttled and the run becomes invalid.'),
    );
    live.chart.draw({ kind: 'offset', points: [], yLabel: '' });
    return live;
  }

  private onProgress(p: Progress): void {
    const r = this.running;
    if (!r) return;
    r.progress = p;
    r.live.time.textContent = `${clockTime(p.elapsedMs)} / ${clockTime(p.totalMs)}`;
    r.live.samples.textContent = count(p.samples);
    r.live.bar.max = p.totalMs;
    r.live.bar.value = Math.min(p.elapsedMs, p.totalMs);
    const stateKey = p.state ?? '';
    if (r.live.state.dataset.state !== stateKey) {
      r.live.state.dataset.state = stateKey;
      r.live.state.replaceChildren(...(p.state ? [this.stateBox(RUN_STATES[p.state], 'warn')] : []));
    }
    r.live.numbers.replaceChildren(...p.numbers.map(([k, v]) => h('div', { class: 'keynum' }, h('dt', {}, k), h('dd', { class: 'num big-num' }, v))));
    r.live.chart.draw({ kind: p.chart.kind, points: p.chart.points, yLabel: p.chart.kind === 'histogram' ? 'ms' : 'offset (ms)' });
  }

  private async finish(outcome: Awaited<RunHandle['done']>): Promise<void> {
    const r = this.running!;
    this.running = null;
    const run: Run = {
      id: store.newId(),
      test: outcome.test,
      settings: r.settings,
      setupId: this.setup.id,
      setupName: this.setup.name,
      ports: r.ports,
      browser: browserName(),
      floor: r.floor,
      date: r.started.toISOString(),
      durationMs: outcome.durationMs,
      stoppedEarly: outcome.stoppedEarly,
      hiddenDuringRun: r.hidden,
      raw: outcome.raw,
      result: outcome.result,
      judgement: outcome.judgement,
    };
    // A valid self-test sets the setup's floor; a round trip its latency (Timing §6.3, §7).
    if (!run.hiddenDuringRun && run.result.test === 'self-test') {
      this.setup.floor = { inputMs: run.result.input.floorMs, ...(run.result.output ? { outputMs: run.result.output.floorMs } : {}) };
      this.setup.browser = run.browser;
    }
    if (!run.hiddenDuringRun && run.result.test === 'round-trip' && run.result.sent > run.result.lost) this.setup.roundTripMs = run.result.median;
    this.shown = run;
    this.runCache.set(run.id, run);
    this.runIndex = [...this.runIndex, store.summarise(run)];
    this.message = `${testInfo(run.test).name} finished`;
    this.render();
    (document.getElementById('start') as HTMLButtonElement | null)?.focus();
    if (this.storageOff) return;
    try {
      this.runIndex = await store.saveRun(run);
      await this.saveSetups();
    } catch {
      this.storageOff = true;
      this.notice = 'Saving the run failed (storage full or not allowed). It stays until you close the tab.';
      this.renderPanel();
    }
  }

  // ---------------------------------------------------------------- report

  private reportChart: (() => void) | null = null;

  async renderReport(): Promise<void> {
    let run = this.shown?.test === this.test ? this.shown : null;
    if (!run) {
      const last = store.lastPerTest(this.runIndex)[this.test];
      if (last && !this.storageOff) {
        run = this.runCache.get(last.id) ?? null;
        if (!run) {
          try {
            run = (await store.loadRun(last.id)) ?? null;
            if (run) this.runCache.set(run.id, run);
          } catch {
            run = null;
          }
          // The user may have moved on while loading.
          if (this.test !== last.test) return;
        }
      }
    }
    if (!run) {
      this.reportChart = null;
      this.els.report.replaceChildren(
        h('section', { class: 'report empty', 'aria-label': 'Report card' }, h('h2', {}, 'Report'), h('p', { class: 'dim' }, `No ${testInfo(this.test).name.toLowerCase()} run for this setup yet. The report card appears here after a run.`)),
      );
      return;
    }
    const card = reportCard(run, { runAgain: () => this.start() });
    this.els.report.replaceChildren(card.el);
    this.reportChart = card.drawChart;
    requestAnimationFrame(() => card.drawChart());
  }

  private redrawCharts(): void {
    this.reportChart?.();
    const r = this.running;
    if (r?.progress) r.live.chart.draw({ kind: r.progress.chart.kind, points: r.progress.chart.points, yLabel: r.progress.chart.kind === 'histogram' ? 'ms' : 'offset (ms)' });
  }

  renderStatus(): void {
    this.els.status.replaceChildren(
      h('a', { href: '/' }, 'Miditools'),
      h('span', { class: 'msg' }, this.message),
      h('span', { class: 'spacer' }),
      h('span', {}, this.hwInputs.length ? `${this.hwInputs.length} MIDI input${this.hwInputs.length > 1 ? 's' : ''}` : 'Simulated ports available'),
      h('span', {}, h('kbd', {}, 'Space'), ' start / stop'),
    );
  }
}
