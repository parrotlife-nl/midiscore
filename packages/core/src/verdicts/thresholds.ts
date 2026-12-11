/**
 * The one threshold config of Miditools (Core spec §4.4). Every verdict and
 * every Practice grade is decided by a row in this file. Tools add rows here,
 * never their own verdict or grade words.
 *
 * All numbers are starting values, to be tuned in the test with real gear.
 * A row without a number in a proposal says so in a `// default, not from a
 * proposal` comment.
 */
import type { StatisticId } from '../stats/timing';

export type Tool = 'Analyzer' | 'Practice' | 'Timing';

export interface ThresholdRow {
  id: string;
  /** The statistic the verdict is based on (see STATISTIC_EXPLANATIONS). */
  statistic: StatisticId;
  /** Unit of the value and the bounds. */
  unit: 'ms' | 'ms/min' | 'ppm';
  /** Largest value that is still tight (inclusive). */
  tightUpper: number;
  /** Largest value that is still acceptable (inclusive); above is loose. */
  acceptableUpper: number;
  /** Fewer samples than this make the verdict short. */
  minSamples: number;
  /** Judge the magnitude: the sign only says which way (ahead/behind, apart/closer). */
  absolute: boolean;
  /**
   * Whether timestamp precision limits this verdict. False for figures fitted
   * over many minutes (a trend), where the floor averages out.
   */
  precisionApplies: boolean;
  usedBy: readonly Tool[];
  /** One line in musician language: what a good value means. */
  explanation: string;
}

export const THRESHOLDS = {
  'performance-spread': {
    id: 'performance-spread',
    statistic: 'performance-spread',
    unit: 'ms',
    tightUpper: 15, // Practice §9.2
    acceptableUpper: 30, // Practice §9.2
    minSamples: 16, // default, not from a proposal: one bar of 16ths
    absolute: false,
    precisionApplies: true,
    usedBy: ['Analyzer', 'Practice'],
    explanation: 'Tight when your notes stay within about 15 ms of your own average timing.',
  },
  'clock-jitter': {
    id: 'clock-jitter',
    statistic: 'clock-jitter',
    unit: 'ms',
    tightUpper: 1, // Timing §8
    acceptableUpper: 3, // Timing §8; any dropped or extra pulse also makes it loose (verdict option forcedLoose)
    minSamples: 1000, // Timing §8: 1,000 pulses
    absolute: false,
    precisionApplies: true,
    usedBy: ['Timing'],
    explanation: 'Tight when almost every clock pulse lands within 1 ms of a perfectly steady clock.',
  },
  // Same statistic and bounds, judged live: 240 pulses (10 beats at 120 BPM) instead of Timing's 1,000,
  // so Analyzer's clock verdict stops reading "short" after seconds, not after 21 s (#7, Core spec §4.4).
  'clock-jitter-live': {
    id: 'clock-jitter-live',
    statistic: 'clock-jitter',
    unit: 'ms',
    tightUpper: 1, // Timing §8
    acceptableUpper: 3, // Timing §8
    minSamples: 240, // #7: Analyzer live minimum
    absolute: false,
    precisionApplies: true,
    usedBy: ['Analyzer'],
    explanation: 'Tight when almost every clock pulse lands within 1 ms of a perfectly steady clock.',
  },
  'tempo-accuracy': {
    id: 'tempo-accuracy',
    statistic: 'tempo-accuracy',
    unit: 'ppm',
    tightUpper: 100, // Timing §8
    acceptableUpper: 1000, // Timing §8 (0.1%)
    minSamples: 1000, // Timing §8: same 1,000-pulse run as clock jitter
    absolute: true,
    // A slope fitted over a run averages timestamp steps out; the reference limit is the computer clock (±50 ppm).
    precisionApplies: false,
    usedBy: ['Timing'],
    explanation: 'Tight when the clock runs within 0.01% of the tempo set on the device.',
  },
  // Live counterpart for Analyzer, matching clock-jitter-live, so clock stability is judged after
  // 240 pulses instead of staying "short" for about 21 s (#7).
  'tempo-accuracy-live': {
    id: 'tempo-accuracy-live',
    statistic: 'tempo-accuracy',
    unit: 'ppm',
    tightUpper: 100, // Timing §8
    acceptableUpper: 1000, // Timing §8 (0.1%)
    minSamples: 240, // #7: Analyzer live minimum
    absolute: true,
    precisionApplies: false,
    usedBy: ['Analyzer'],
    explanation: 'Tight when the clock runs within 0.01% of the tempo set on the device.',
  },
  'follow-spread': {
    id: 'follow-spread',
    statistic: 'follow-spread',
    unit: 'ms',
    tightUpper: 2, // Timing §8
    acceptableUpper: 6, // Timing §8
    minSamples: 200, // default, not from a proposal: matches Timing's ping minimum
    absolute: false,
    precisionApplies: true,
    usedBy: ['Timing'],
    explanation: 'Tight when a following device keeps its notes within a 2 ms band.',
  },
  'latency-median': {
    id: 'latency-median',
    statistic: 'latency-median',
    unit: 'ms',
    tightUpper: 3, // Timing §8
    acceptableUpper: 8, // Timing §8
    minSamples: 200, // Timing §8: 200 pings
    absolute: false,
    precisionApplies: true,
    usedBy: ['Timing'],
    explanation: 'Tight when a typical message is back within 3 ms.',
  },
  'latency-spread': {
    id: 'latency-spread',
    statistic: 'latency-spread',
    unit: 'ms',
    tightUpper: 1, // Timing §8
    acceptableUpper: 3, // Timing §8
    minSamples: 200, // Timing §8: 200 pings
    absolute: false,
    precisionApplies: true,
    usedBy: ['Timing'],
    explanation: 'Tight when even the slowest messages take at most 1 ms longer than a typical one.',
  },
  'drift-offset': {
    id: 'drift-offset',
    statistic: 'drift-offset',
    unit: 'ms',
    tightUpper: 2, // Timing §8
    acceptableUpper: 5, // Timing §8
    minSamples: 200, // default, not from a proposal: about 100 s of beats at 120 BPM
    absolute: true,
    precisionApplies: true,
    usedBy: ['Timing'],
    explanation: 'Tight when the two devices sit within 2 ms of each other on average.',
  },
  'drift-trend': {
    id: 'drift-trend',
    statistic: 'drift-trend',
    unit: 'ms/min',
    tightUpper: 1, // Timing §8
    acceptableUpper: 5, // Timing §8
    minSamples: 200, // default, not from a proposal: about 100 s of beats at 120 BPM
    absolute: true,
    precisionApplies: false,
    usedBy: ['Timing'],
    explanation: 'Tight when the two devices move apart by at most 1 ms per minute.',
  },
} as const satisfies Record<string, ThresholdRow>;

export type MeasurementId = keyof typeof THRESHOLDS;

/** Tests judged on two numbers, where the worse verdict decides (Timing §8). */
export const COMBINED_MEASUREMENTS = {
  'round-trip-latency': ['latency-median', 'latency-spread'],
  drift: ['drift-offset', 'drift-trend'],
  'clock-stability': ['clock-jitter', 'tempo-accuracy'],
  'clock-stability-live': ['clock-jitter-live', 'tempo-accuracy-live'],
} as const satisfies Record<string, readonly MeasurementId[]>;

// Practice's per-note grades (Practice §9.1). Their own words, so tight /
// acceptable / loose keep one meaning across Miditools.

export interface GradeRow {
  grade: 'on' | 'close' | 'off';
  /** Largest absolute offset from the expected time at Normal strictness (inclusive), ms. */
  upperMs: number;
  /** Credit towards the take's score. */
  credit: number;
}

export const GRADE_WINDOWS: readonly GradeRow[] = [
  { grade: 'on', upperMs: 20, credit: 1.0 }, // Practice §9.1
  { grade: 'close', upperMs: 45, credit: 0.7 }, // Practice §9.1
  { grade: 'off', upperMs: 90, credit: 0.4 }, // Practice §9.1
];

/** Credit for a missed expected note, and for an extra played note (which also counts against the score). */
export const MISSED_CREDIT = 0; // Practice §9.1
export const EXTRA_CREDIT = 0; // Practice §9.1

/** Multiplier on every grade window (Practice §9.1). */
export const STRICTNESS = {
  relaxed: 1.5,
  normal: 1,
  strict: 0.6,
} as const;

// Close hits (Core spec §4.4). The retrigger filter must stay below the flam
// window, or a real flam would be thrown away as a double trigger.

/** A second hit on the same voice within this many ms is ignored (pad crosstalk, double triggers). */
export const RETRIGGER_FILTER_MS = 8; // Core spec §4.4, Practice §9.3

/** Two hits on the same or related voices this far apart are a flam. */
export const FLAM_WINDOW_MS = {
  lower: 10, // Core spec §4.4, Analyzer §6
  upper: 40, // Analyzer §6: "roughly 10–40 ms"
} as const;

/** A slaved device's constant follow offset is flagged (not judged) above this. */
export const FOLLOW_OFFSET_FLAG_MS = 10; // Timing §6.2
