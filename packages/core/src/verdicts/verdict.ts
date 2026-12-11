import {
  COMBINED_MEASUREMENTS,
  GRADE_WINDOWS,
  STRICTNESS,
  THRESHOLDS,
  type MeasurementId,
  type ThresholdRow,
} from './thresholds';

/** The verdict scale, the same three words in every tool (Core spec §4.4). */
export type ScaleWord = 'tight' | 'acceptable' | 'loose';

/**
 * A verdict: a scale word, or one of the two states.
 * - `cant-tell`: the timestamps are too coarse to decide.
 * - `short`: too few samples for the row's minimum.
 * A closed set: tools add threshold rows, never words.
 */
export type Verdict = ScaleWord | 'cant-tell' | 'short';

export const VERDICTS: readonly Verdict[] = ['tight', 'acceptable', 'loose', 'cant-tell', 'short'];

/** What each word means, one line each, for legends and tooltips. */
export const VERDICT_EXPLANATIONS: Readonly<Record<Verdict, string>> = {
  tight: 'As steady as you could ask for.',
  acceptable: 'Fine for most music, but you may hear it in exposed parts.',
  loose: 'Steady enough to notice; worth fixing.',
  'cant-tell': "This browser's timestamps are too coarse to tell; try a more precise browser.",
  short: 'Too few samples for a reliable verdict; run longer.',
};

/** Practice's per-note grades (Practice §9.1); a closed set, separate from the verdict scale. */
export type Grade = 'on' | 'close' | 'off' | 'missed' | 'extra';

export const GRADES: readonly Grade[] = ['on', 'close', 'off', 'missed', 'extra'];

export type Strictness = keyof typeof STRICTNESS;

export interface VerdictOptions {
  /** Number of samples the value was computed from. */
  samples: number;
  /** The precision floor of the setup, ms (from the precision self-test). */
  precisionFloorMs: number;
  /**
   * Forces loose whatever the value, with this text as the reason; for
   * counted faults that are kept out of the statistic (Timing §8: any dropped
   * or extra clock pulse makes clock stability loose).
   */
  forcedLoose?: string;
}

export interface VerdictResult {
  verdict: Verdict;
  /** One line naming the number the verdict is based on. */
  reason: string;
  /** For `short` and `cant-tell`: the scale word the value alone would give. */
  provisional?: ScaleWord;
  /**
   * For `cant-tell`: the range of scale words the true value may fall in,
   * given the precision floor (e.g. tight … acceptable).
   */
  between?: readonly [ScaleWord, ScaleWord];
}

const NAMES: Readonly<Record<MeasurementId, string>> = {
  'performance-spread': 'timing spread',
  'clock-jitter': 'clock jitter (P99)',
  'clock-jitter-live': 'clock jitter (P99)',
  'tempo-accuracy': 'tempo accuracy',
  'tempo-accuracy-live': 'tempo accuracy',
  'follow-spread': 'follow spread (P99 − P1)',
  'latency-median': 'median round trip',
  'latency-spread': 'latency spread (P99 − median)',
  'drift-offset': 'mean offset',
  'drift-trend': 'drift',
};

function fmt(v: number, unit: string): string {
  return `${Number(v.toFixed(2))} ${unit}`;
}

function scaleWord(row: ThresholdRow, v: number): ScaleWord {
  if (v <= row.tightUpper) return 'tight';
  if (v <= row.acceptableUpper) return 'acceptable';
  return 'loose';
}

/**
 * Decides the verdict for one measurement.
 *
 * Rules, in order:
 * 1. `forcedLoose` given: loose.
 * 2. Can't tell: the row is precision-limited, the floor is more than half
 *    the tight bound (Timing §7: the floor then cannot separate tight from
 *    acceptable), and the value is not clearly loose (value − floor is at or
 *    below the acceptable bound). A clearly loose value stays loose.
 * 3. Short: fewer samples than the row's minimum.
 * 4. Otherwise the scale word: tight when value ≤ tight bound, acceptable when
 *    ≤ acceptable bound, loose above. Bounds are inclusive.
 *
 * Can't tell is checked before short because more samples do not fix coarse
 * timestamps. Both states carry the provisional word the value alone gives.
 * Rows marked `absolute` judge the magnitude of the value.
 */
export function verdict(measurementId: MeasurementId, value: number, options: VerdictOptions): VerdictResult {
  const row: ThresholdRow = THRESHOLDS[measurementId];
  if (!row) throw new RangeError(`verdict: unknown measurement "${measurementId}"`);
  if (!Number.isFinite(value)) throw new RangeError(`verdict: value must be a finite number (got ${value})`);
  const { samples, precisionFloorMs: floor, forcedLoose } = options;
  if (!(samples >= 0)) throw new RangeError(`verdict: samples must be ≥ 0 (got ${samples})`);
  if (!(floor >= 0)) throw new RangeError(`verdict: precisionFloorMs must be ≥ 0 (got ${floor})`);

  const v = row.absolute ? Math.abs(value) : value;
  const name = NAMES[measurementId];
  const shown = fmt(value, row.unit);

  if (forcedLoose !== undefined) return { verdict: 'loose', reason: `Loose: ${forcedLoose}.` };

  const word = scaleWord(row, v);
  const isShort = samples < row.minSamples;
  const shortNote = isShort ? ` Also only ${samples} of ${row.minSamples} samples.` : '';

  const between = [scaleWord(row, Math.max(0, v - floor)), scaleWord(row, v + floor)] as const;
  // Coarse timestamps only matter when they could change the word.
  if (row.precisionApplies && floor > row.tightUpper / 2 && v - floor <= row.acceptableUpper && between[0] !== between[1]) {
    return {
      verdict: 'cant-tell',
      reason:
        `Can't tell: ${name} ${shown} could be ${between[0]} or ${between[1]}; ` +
        `this browser's timestamps are only precise to ±${fmt(floor, 'ms')}.${shortNote}`,
      provisional: word,
      between,
    };
  }

  if (isShort) {
    return {
      verdict: 'short',
      reason: `Short: only ${samples} of ${row.minSamples} samples; ${name} ${shown} would read ${word}.`,
      provisional: word,
    };
  }

  const bound =
    word === 'tight'
      ? `at most ${fmt(row.tightUpper, row.unit)}`
      : word === 'acceptable'
        ? `at most ${fmt(row.acceptableUpper, row.unit)}`
        : `above ${fmt(row.acceptableUpper, row.unit)}`;
  const cap = word[0]!.toUpperCase() + word.slice(1);
  return { verdict: word, reason: `${cap}: ${name} ${shown} is ${bound}.` };
}

const ORDER: Readonly<Record<Verdict, number>> = {
  tight: 0,
  acceptable: 1,
  short: 2,
  'cant-tell': 3,
  loose: 4,
};

/**
 * For a test judged on several numbers (COMBINED_MEASUREMENTS): the worse
 * verdict decides (Timing §8). A decided loose wins outright, since nothing
 * the other number says can improve it; otherwise an undecided part (can't
 * tell, then short) keeps the whole test undecided. Throws on an empty list.
 */
export function worstVerdict(results: readonly VerdictResult[]): VerdictResult {
  if (results.length === 0) throw new RangeError('worstVerdict: no results');
  return results.reduce((worst, r) => (ORDER[r.verdict] > ORDER[worst.verdict] ? r : worst));
}

export type CombinedMeasurementId = keyof typeof COMBINED_MEASUREMENTS;

/** Grade one matched note by its offset from the expected time (Practice §9.1); beyond Off it is missed. */
export function gradeForOffset(offsetMs: number, strictness: Strictness = 'normal'): Exclude<Grade, 'extra'> {
  if (!Number.isFinite(offsetMs)) throw new RangeError(`gradeForOffset: offset must be a finite number (got ${offsetMs})`);
  const a = Math.abs(offsetMs);
  const k = STRICTNESS[strictness];
  for (const row of GRADE_WINDOWS) if (a <= row.upperMs * k) return row.grade;
  return 'missed';
}
