/**
 * The measurement-specific statistics named in the Core spec §4.4 table, plus
 * the companion figures the tools show next to them. All inputs and outputs
 * are milliseconds on the performance.now() timeline (§4.2). Empty input
 * throws, as in ./basic.
 */
import { assertSamples, jitter, mean, percentileOfSorted, sortedCopy, standardDeviation, type Jitter } from './basic';
import { lineFit } from './fit';

/** MIDI clock resolution: 24 pulses per quarter note. */
export const PULSES_PER_QUARTER = 24;

export interface PerformanceSpread {
  n: number;
  /** Mean offset: negative = ahead (pushing), positive = behind (laid back). */
  pushPull: number;
  /** Standard deviation of the offsets after removing the mean. */
  spread: number;
}

/**
 * Performance spread (Analyzer, Practice): note offsets against the expected
 * times. The mean is push/pull, reported on its own; the spread is what is
 * left after removing it, so a player who is consistently 15 ms late still
 * counts as tight.
 */
export function performanceSpread(offsets: readonly number[]): PerformanceSpread {
  assertSamples(offsets, 'performanceSpread');
  return { n: offsets.length, pushPull: mean(offsets), spread: standardDeviation(offsets) };
}

export interface IntervalJitter extends Jitter {
  n: number;
  /** The median pulse interval the deviations are taken from. */
  medianInterval: number;
}

/**
 * Interval jitter: each interval between consecutive times against the median
 * interval, as P50/P99 of the absolute deviation. Always shown, but it
 * overstates what a following device hears; clockJitter decides the verdict.
 * Callers keep dropped and extra pulses out of `times` first.
 */
export function intervalJitter(times: readonly number[]): IntervalJitter {
  assertSamples(times, 'intervalJitter');
  if (times.length < 2) throw new RangeError('intervalJitter: needs at least two times');
  const intervals: number[] = [];
  for (let i = 1; i < times.length; i++) intervals.push(times[i]! - times[i - 1]!);
  const medianInterval = percentileOfSorted(sortedCopy(intervals), 50);
  return { n: intervals.length, medianInterval, ...jitter(intervals, medianInterval) };
}

export interface ClockJitter extends Jitter {
  n: number;
  /** Slope of the fitted line: the true pulse interval. */
  msPerPulse: number;
  /** Tempo from the slope, at 24 pulses per quarter. */
  bpm: number;
  /** Phase residual per pulse (time − fitted time), in input order. */
  residuals: number[];
}

/**
 * Clock jitter (Analyzer, Timing): a least-squares line through pulse number
 * against time; the residuals are the phase jitter and the slope the tempo.
 * The verdict statistic is `p99`, the P99 of the absolute residuals.
 *
 * `pulseNumbers` lets a caller drop pulses (dropped or extra) from `times` but
 * keep the others at their true position; it defaults to 0, 1, 2, ….
 */
export function clockJitter(times: readonly number[], pulseNumbers?: readonly number[]): ClockJitter {
  const x = pulseNumbers ?? times.map((_, i) => i);
  const fit = lineFit(x, times);
  return {
    n: times.length,
    msPerPulse: fit.slope,
    bpm: 60000 / (fit.slope * PULSES_PER_QUARTER),
    residuals: fit.residuals,
    ...jitter(fit.residuals, 0),
  };
}

export interface TempoAccuracy {
  /** Tempo from the fitted pulse spacing. */
  bpm: number;
  /** Deviation from the nominal tempo in parts per million; positive = slow (pulses too far apart). */
  ppm: number;
  /** True when |ppm| is below the computer clock's own accuracy (~±50 ppm, Timing §6.1). */
  withinReference: boolean;
}

/** The computer's clock is the reference; it is only accurate to roughly ±50 ppm (Timing §6.1). */
export const REFERENCE_ACCURACY_PPM = 50;

/** Tempo accuracy (Timing §6.1): the fitted line's slope against the tempo set on the device. */
export function tempoAccuracy(times: readonly number[], nominalBpm: number, pulseNumbers?: readonly number[]): TempoAccuracy {
  if (!(nominalBpm > 0)) throw new RangeError(`tempoAccuracy: nominalBpm must be > 0 (got ${nominalBpm})`);
  const { msPerPulse, bpm } = clockJitter(times, pulseNumbers);
  const ppm = (msPerPulse / (60000 / (nominalBpm * PULSES_PER_QUARTER)) - 1) * 1e6;
  return { bpm, ppm, withinReference: Math.abs(ppm) < REFERENCE_ACCURACY_PPM };
}

export interface FollowSpread {
  n: number;
  /** Median offset: a constant delay that can be compensated; reported, not judged. */
  offset: number;
  /** P99 − P1 of the offsets: the verdict statistic. */
  spread: number;
  /** Standard deviation of the offsets, shown alongside. */
  sd: number;
}

/** Follow spread (Timing): a slaved device's note offsets against the scheduled 16th positions. */
export function followSpread(offsets: readonly number[]): FollowSpread {
  assertSamples(offsets, 'followSpread');
  const s = sortedCopy(offsets);
  return {
    n: s.length,
    offset: percentileOfSorted(s, 50),
    spread: percentileOfSorted(s, 99) - percentileOfSorted(s, 1),
    sd: standardDeviation(offsets),
  };
}

export interface LatencySpread {
  n: number;
  median: number;
  p99: number;
  min: number;
  max: number;
  /** P99 − median of the delays: the spread verdict statistic. */
  spread: number;
}

/** Latency spread (Timing): round-trip delays of matched pings; lost pings are kept out by the caller. */
export function latencySpread(delays: readonly number[]): LatencySpread {
  assertSamples(delays, 'latencySpread');
  const s = sortedCopy(delays);
  const med = percentileOfSorted(s, 50);
  const p99 = percentileOfSorted(s, 99);
  return { n: s.length, median: med, p99, min: s[0]!, max: s[s.length - 1]!, spread: p99 - med };
}

export interface Drift {
  n: number;
  /** Mean offset of device B against device A: one consistently behind the other. */
  meanOffset: number;
  /** Slope of offset against time, in ms per minute: the devices drifting apart. */
  trendMsPerMinute: number;
  /** Standard deviation of the offsets, shown alongside. */
  sd: number;
}

/**
 * Drift (Timing): per beat, the time of that beat (ms) and the offset of
 * device B against device A (ms). The trend is the least-squares slope of
 * offset against time, scaled to ms per minute.
 */
export function drift(times: readonly number[], offsets: readonly number[]): Drift {
  const fit = lineFit(times, offsets);
  return {
    n: offsets.length,
    meanOffset: mean(offsets),
    trendMsPerMinute: fit.slope * 60000,
    sd: standardDeviation(offsets),
  };
}

/** Every statistic a tool may show, by id. */
export type StatisticId =
  | 'push-pull'
  | 'performance-spread'
  | 'interval-jitter'
  | 'clock-jitter'
  | 'tempo'
  | 'tempo-accuracy'
  | 'follow-offset'
  | 'follow-spread'
  | 'latency-median'
  | 'latency-spread'
  | 'drift-offset'
  | 'drift-trend';

/** One line in musician language per statistic (Core spec §7). */
export const STATISTIC_EXPLANATIONS: Readonly<Record<StatisticId, string>> = {
  'push-pull': 'How far ahead (pushing) or behind (laid back) you play on average.',
  'performance-spread': 'How much your notes wander around your own average timing; smaller is tighter.',
  'interval-jitter': 'How much the gap between clock pulses varies; it looks worse than what a following device hears.',
  'clock-jitter': 'How far clock pulses stray from a perfectly steady clock; this is what following devices hear.',
  tempo: 'The tempo the clock really runs at, from its average pulse spacing.',
  'tempo-accuracy': 'How far the real tempo is from the tempo set on the device, in millionths (100 ppm is 0.012 BPM at 120).',
  'follow-offset': 'How late a following device plays on average; a fixed delay you can compensate.',
  'follow-spread': 'How much a following device wobbles around its own average delay.',
  'latency-median': 'How long a typical message takes to go out and come back.',
  'latency-spread': 'How much longer the slowest messages take than a typical one.',
  'drift-offset': 'How far one device sits behind the other on average.',
  'drift-trend': 'How fast two devices move apart, in ms per minute.',
};
