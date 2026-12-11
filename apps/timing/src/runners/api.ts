/**
 * The contract between the test runners and the UI. A runner wires ports and the scheduler, collects raw samples,
 * reports live progress, and ends in a raw record plus its analysis. Runners never touch the DOM.
 */
import type { MidiInputPort, MidiOutputPort, Scheduler, SetupFloor, TimerClock } from '@miditools/core';
import type { Judgement, RawData, TestId, TestResult, TestSettings } from '../types';
import type { Analyser } from '../analysis/analyser';

export interface RunContext {
  /** Real time (performance clock) for live ports; a virtual or accelerated clock for simulated ones. */
  clock: TimerClock;
  /**
   * The page's scheduler on `clock` (Core spec §4.2: one scheduler per page). Runners stop it at the end of a run;
   * scheduling again starts it once more.
   */
  scheduler: Scheduler;
  settings: TestSettings;
  input?: MidiInputPort;
  output?: MidiOutputPort;
  /** Drift with device B on its own port. */
  inputB?: MidiInputPort;
  floor: SetupFloor;
  /** Computes the final statistics; the page's sends large runs to a worker. Without one, analysis runs inline. */
  analyser?: Analyser;
  /** Called once when collecting ends and the statistics are computed; a long run takes a moment. */
  onAnalysing?: () => void;
  /** Called a few times per second (on the run's own clock) with the figures so far. */
  onProgress?: (p: Progress) => void;
}

export interface Progress {
  elapsedMs: number;
  /** Planned duration, for a progress bar. */
  totalMs: number;
  samples: number;
  /** A few live numbers, label → formatted value ("Phase jitter P99" → "0.42 ms"). */
  numbers: [string, string][];
  /** Live chart: points [x ms since start, y]; the UI draws offset-over-time or a histogram from it. */
  chart: { kind: 'offset' | 'histogram'; points: [number, number][] };
  /** A designed state to show while running, e.g. no clock received yet. */
  state?: RunState;
}

/** Timing §12 designed states that a runner can detect. */
export type RunState = 'no-clock' | 'nothing-coming-in' | 'loopback-not-connected' | 'wrong-port';

export interface RunOutcome {
  test: TestId;
  raw: RawData | null;
  result: TestResult;
  judgement: Judgement | null;
  durationMs: number;
  stoppedEarly: boolean;
}

export interface RunHandle {
  /** Stop early: the run is then marked short (stoppedEarly). */
  stop(): void;
  done: Promise<RunOutcome>;
}

export type Runner = (ctx: RunContext) => RunHandle;
