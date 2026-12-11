/**
 * The data model of Timing: tests, settings, raw samples, results and runs. Shared by the runners (src/runners),
 * the analysis (src/analysis), storage and export, and the UI. Times are ms on the performance.now() timeline.
 */
import type { PrecisionResult, OutputSchedulingResult, Verdict, VerdictResult } from '@miditools/core';

export type TestId = 'self-test' | 'clock-stability' | 'clock-follow' | 'round-trip' | 'drift' | 'own-clock';

export type Length = 'quick' | 'default' | 'long';

/** Settings a run starts from; only the fields a test uses are read. */
export interface TestSettings {
  length: Length;
  /** Clock stability: tempo set on the device (optional, enables tempo accuracy). Follow, drift, own clock: tempo Timing sends. */
  bpm?: number;
  /** Clock follow: the follower plays a note every 16th or every beat. */
  noteEvery?: '16th' | 'beat';
  /** Clock follow: step the tempo 120 → 125 BPM halfway. */
  tempoStep?: boolean;
  /** Round trip: CC messages per second sent alongside the pings (0 = off). */
  loadPerSecond?: number;
  /** Drift: who sends the clock. */
  driftClock?: 'timing' | 'device-a' | 'free-run';
  /** Drift: B arrives on its own input port, or on the same port as A on another channel. */
  driftSplit?: 'ports' | 'channels';
}

/** Ports a run uses, by id; names are kept with the run for display. */
export interface RunPorts {
  input?: { id: string; name: string };
  output?: { id: string; name: string };
  /** Drift with B on its own port. */
  inputB?: { id: string; name: string };
}

// Raw samples: everything needed to re-analyse a run when the statistics change (Timing §9).

export interface ClockRaw {
  kind: 'clock';
  /** Every 0xF8 timestamp, in arrival order. */
  pulses: number[];
  /** Start / Stop / Continue with their times. */
  transport: { t: number; type: 'start' | 'stop' | 'continue' }[];
}

export interface PingRaw {
  kind: 'pings';
  /** One per ping: scheduled send time, note and velocity, and the matched return time (null = lost). */
  pings: { sent: number; note: number; velocity: number; returned: number | null }[];
  /** CC messages per second sent alongside (0 = no load). */
  loadPerSecond: number;
  /** Messages that came back unmatched (wrong note/velocity, or on the wrong port). */
  unmatched: number;
}

export interface FollowRaw {
  kind: 'follow';
  /** Scheduled send time of every clock pulse and the Start. */
  clockSent: number[];
  startSent: number;
  /** Time of the tempo step, when there was one. */
  tempoStepAt?: number;
  /** Note On times received from the follower. */
  notes: number[];
  /** Grid the notes are expected on: '16th' or 'beat'. */
  noteEvery: '16th' | 'beat';
}

export interface DriftRaw {
  kind: 'drift';
  /** Note On times from device A and device B. */
  a: number[];
  b: number[];
  mode: 'timing' | 'device-a' | 'free-run';
}

export type RawData = ClockRaw | PingRaw | FollowRaw | DriftRaw;

// Results per test. Every number in ms unless named otherwise.

export interface ClockStabilityResult {
  test: 'clock-stability' | 'own-clock';
  pulses: number;
  dropped: number;
  extra: number;
  intervalJitter: { p50: number; p99: number; max: number; medianInterval: number };
  phaseJitter: { p50: number; p99: number; max: number };
  bpm: number;
  /** Present when a nominal tempo was given. */
  tempoAccuracy?: { ppm: number; withinReference: boolean };
  /** Tempo per 10 s window: [window start (ms since first pulse), bpm]. */
  tempoWindows: [number, number][];
  /** Chart data: phase residual per pulse [ms since first pulse, residual]. */
  residuals: [number, number][];
  intervals: number[];
}

export interface RoundTripResult {
  test: 'round-trip';
  sent: number;
  lost: number;
  unmatched: number;
  median: number;
  p99: number;
  min: number;
  max: number;
  spread: number;
  loadPerSecond: number;
  delays: number[];
}

export interface FollowResult {
  test: 'clock-follow';
  notes: number;
  /** Median offset (constant delay), flagged above FOLLOW_OFFSET_FLAG_MS. */
  offset: number;
  offsetFlagged: boolean;
  spread: number;
  sd: number;
  /** Start → first note. */
  startResponse: number | null;
  /** Beats after the tempo step until the spread is back within acceptable; null = never, undefined = no step. */
  tempoChangeBeats?: number | null;
  /** [ms since start, offset] per note. */
  offsets: [number, number][];
}

export interface DriftResult {
  test: 'drift';
  beats: number;
  meanOffset: number;
  trendMsPerMinute: number;
  sd: number;
  /** "a 16th apart after 7 minutes" (free-run), when the trend is not ~0. */
  musicianLine?: string;
  /** [ms since start, offset of B against A]. */
  offsets: [number, number][];
}

export interface SelfTestResult {
  test: 'self-test';
  input: PrecisionResult;
  /** Present when a loopback was connected. */
  output?: OutputSchedulingResult;
  /** The own-clock run done as part of the self-test. */
  ownClock?: ClockStabilityResult;
}

export type TestResult = ClockStabilityResult | RoundTripResult | FollowResult | DriftResult | SelfTestResult;

/** The precision floor a run was judged with, per direction (Timing §7). */
export interface Floor {
  inputMs: number;
  outputMs?: number;
}

export interface Judgement {
  /** The deciding verdict (worst of the parts). */
  verdict: Verdict;
  reason: string;
  /** Every part, by measurement id, e.g. latency-median and latency-spread. */
  parts: { measurement: string; result: VerdictResult }[];
  /** Plain-words advice, only when there is something to do (Timing §8). */
  advice?: string;
  /** The run was stopped early. */
  stoppedEarly: boolean;
}

export interface Run {
  /** Random id. */
  id: string;
  test: TestId;
  settings: TestSettings;
  setupId: string;
  /** Snapshot of the setup name at run time. */
  setupName: string;
  ports: RunPorts;
  browser: string;
  floor: Floor;
  /** ISO date. */
  date: string;
  durationMs: number;
  stoppedEarly: boolean;
  /** Set when the tab was hidden during the run (Timing §16): the run is invalid. */
  hiddenDuringRun: boolean;
  raw: RawData | null;
  result: TestResult;
  judgement: Judgement | null;
}

/** A named setup (Core spec §4.3), kept locally until core has the shared model. */
export interface Setup {
  id: string;
  name: string;
  description: string;
  ports: RunPorts;
  browser: string;
  os: string;
  floor?: Floor;
  /** Median MIDI round trip from the last round-trip run (Timing §6.3). */
  roundTripMs?: number;
  created: string;
}
