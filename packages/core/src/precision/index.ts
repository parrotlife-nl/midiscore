/**
 * Precision self-test, timestamp-resolution part (Core spec §4.3, Timing §7).
 *
 * The precision floor is the smallest time step the setup's timestamps can
 * reliably show. Every live tool shows it, and verdicts read `cant-tell` when
 * it is too coarse for the measurement (see verdicts/verdict.ts).
 */
import { sortedCopy } from '../stats/basic';

/** A millisecond clock on the performance.now() timeline. */
export type Clock = () => number;

export interface TimestampResolutionOptions {
  /** Defaults to performance.now(). Injected in tests. */
  clock?: Clock;
  /** Stop once this many clock steps have been seen. */
  targetSteps?: number;
  /** Hard cap on clock reads, so a clock that never advances still ends. */
  maxReads?: number;
  /** Stop after this much time on the clock itself, ms. */
  budgetMs?: number;
  /**
   * Timestamps of a burst of incoming MIDI messages (MIDIMessageEvent
   * timeStamp), when available. Input timestamps can be coarser than
   * performance.now() (quantized to 1 ms by some browsers and OSes).
   */
  eventTimestamps?: readonly number[];
  /** Defaults to globalThis.crossOriginIsolated (finer timers when true). */
  crossOriginIsolated?: boolean;
  /** Browser name and version, stored with the result. */
  browser?: string;
}

export interface PrecisionResult {
  /** The precision floor: the larger of the clock step and the input step, ms. */
  floorMs: number;
  method: 'performance-now' | 'performance-now+midi-input';
  /** Clock reads taken. */
  samples: number;
  /** Positive clock steps seen. */
  steps: number;
  /** Smallest reliable step of performance.now(), ms. */
  clockStepMs: number;
  /** Grid the MIDI input timestamps are quantized to, ms, when they are; otherwise absent. */
  inputQuantumMs?: number;
  /** Number of event timestamps used. */
  eventSamples?: number;
  crossOriginIsolated: boolean;
  browser?: string;
}

/**
 * Output-scheduling part of the self-test: the jitter of scheduled sends
 * through a loopback (Timing §6.5, §7). Measured by Timing with the scheduler;
 * only the shape of the result is defined here.
 */
export interface OutputSchedulingResult {
  /** The output precision floor: P99 of the absolute deviation from the scheduled times, ms. */
  floorMs: number;
  p50Ms: number;
  p99Ms: number;
  maxMs: number;
  samples: number;
  method: 'loopback';
  browser?: string;
}

/** Steps are rounded to 1 ns so floating-point noise does not invent distinct step sizes. */
const STEP_GRID_MS = 1e-6;

/** Share of steps that may be smaller than the floor; see smallestReliableStep. */
const RELIABLE_FRACTION = 0.1;

/**
 * The smallest step that is reliable: the observed step at the 10th
 * percentile (lower rank, so it is a step that really occurred). Timers in
 * some browsers add random fuzz, which yields an occasional step far below
 * the real resolution; requiring a tenth of the steps to be this small or
 * smaller keeps such outliers from defining the floor.
 */
export function smallestReliableStep(steps: readonly number[]): number {
  const positive = steps.filter((s) => s > 0).map((s) => Math.round(s / STEP_GRID_MS) * STEP_GRID_MS);
  if (positive.length === 0) throw new RangeError('smallestReliableStep: no positive steps');
  const s = sortedCopy(positive);
  return s[Math.floor((s.length - 1) * RELIABLE_FRACTION)]!;
}

/** True when every timestamp is a whole multiple of `quantumMs` (within 1 ns). */
export function isQuantized(timestamps: readonly number[], quantumMs: number): boolean {
  if (!(quantumMs > 0)) return false;
  return timestamps.every((t) => Math.abs(t - Math.round(t / quantumMs) * quantumMs) <= STEP_GRID_MS);
}

/** Grids browsers are known to stamp MIDI input on, coarsest first. */
const INPUT_GRIDS_MS = [1, 0.5, 0.2, 0.1, 0.05, 0.02, 0.01, 0.005];

function inputQuantum(timestamps: readonly number[]): number | undefined {
  // Messages are usually more than a grid step apart, so the gaps between them can't reveal the grid;
  // whether every stamp sits on a known grid can. Five stamps make a chance fit on a coarser grid unlikely (≤ 1e-5).
  if (timestamps.length >= 5) {
    const grid = INPUT_GRIDS_MS.find((q) => isQuantized(timestamps, q));
    if (grid !== undefined) return grid;
  }
  const t = sortedCopy(timestamps);
  const steps: number[] = [];
  for (let i = 1; i < t.length; i++) steps.push(t[i]! - t[i - 1]!);
  if (!steps.some((s) => s > 0)) return undefined;
  // Gaps between messages also include wire time and the sender's spacing, so
  // they only say something about resolution when every timestamp sits on
  // the same grid.
  const step = smallestReliableStep(steps);
  return isQuantized(t, step) ? step : undefined;
}

/**
 * Measures the timestamp resolution. Reads the clock in a tight loop until
 * `targetSteps` (default 200) positive steps are seen, `budgetMs` (default
 * 250) passes, or `maxReads` (default 1,000,000) is reached. Throws when the
 * clock never advanced.
 */
export function measureTimestampResolution(options: TimestampResolutionOptions = {}): PrecisionResult {
  const clock = options.clock ?? (() => performance.now());
  const targetSteps = options.targetSteps ?? 200;
  const maxReads = options.maxReads ?? 1_000_000;
  const budgetMs = options.budgetMs ?? 250;

  const steps: number[] = [];
  const start = clock();
  let prev = start;
  let reads = 1;
  while (reads < maxReads && steps.length < targetSteps) {
    const now = clock();
    reads++;
    if (now > prev) {
      steps.push(now - prev);
      prev = now;
      if (now - start >= budgetMs) break;
    }
  }
  if (steps.length === 0) throw new RangeError(`measureTimestampResolution: the clock did not advance in ${reads} reads`);

  const clockStepMs = smallestReliableStep(steps);
  const events = options.eventTimestamps;
  const quantum = events && events.length >= 2 ? inputQuantum(events) : undefined;
  const isolated =
    options.crossOriginIsolated ?? (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated ?? false;

  const result: PrecisionResult = {
    floorMs: Math.max(clockStepMs, quantum ?? 0),
    method: events && events.length >= 2 ? 'performance-now+midi-input' : 'performance-now',
    samples: reads,
    steps: steps.length,
    clockStepMs,
    crossOriginIsolated: isolated,
  };
  if (quantum !== undefined) result.inputQuantumMs = quantum;
  if (events && events.length >= 2) result.eventSamples = events.length;
  if (options.browser !== undefined) result.browser = options.browser;
  return result;
}
