/**
 * Basic descriptive statistics on samples in milliseconds.
 *
 * Contract (Core spec §4.4): percentiles are taken over all samples, with no
 * smoothing or outlier removal first. Callers that must keep outliers out of a
 * figure (dropped clock pulses, lost pings) filter them before calling and
 * report them separately.
 *
 * Empty input: every function here throws a RangeError rather than returning
 * NaN, so a missing measurement can never turn silently into a verdict. Inputs
 * containing NaN or ±Infinity also throw. Callers check the sample count first
 * (the verdict's `short` state covers "too few samples").
 */

export function assertSamples(values: readonly number[], what = 'values'): void {
  if (values.length === 0) throw new RangeError(`${what}: no samples`);
  for (const v of values) {
    if (!Number.isFinite(v)) throw new RangeError(`${what}: contains a non-finite value (${v})`);
  }
}

/** Ascending copy; the input is never reordered. */
export function sortedCopy(values: readonly number[]): number[] {
  return [...values].sort((a, b) => a - b);
}

/**
 * Percentile `p` (0–100) of an already sorted array.
 *
 * Method: linear interpolation between closest ranks, h = (n − 1) · p / 100,
 * the result interpolates sorted[floor(h)] and sorted[ceil(h)]. This is
 * Hyndman & Fan type 7, the default of NumPy, R and Excel's PERCENTILE.INC:
 * P0 is the minimum, P100 the maximum, P50 the usual median, and the result is
 * monotonic in p and never leaves the sample range.
 */
export function percentileOfSorted(sorted: ArrayLike<number>, p: number): number {
  const n = sorted.length;
  if (n === 0) throw new RangeError('percentile: no samples');
  if (!(p >= 0 && p <= 100)) throw new RangeError(`percentile: p must be within 0–100 (got ${p})`);
  const h = ((n - 1) * p) / 100;
  const lo = Math.floor(h);
  const hi = Math.ceil(h);
  const a = sorted[lo]!;
  const b = sorted[hi]!;
  return a + (b - a) * (h - lo);
}

/** Percentile `p` (0–100) over all samples; see percentileOfSorted for the method. */
export function percentile(values: readonly number[], p: number): number {
  assertSamples(values, 'percentile');
  return percentileOfSorted(sortedCopy(values), p);
}

export function median(values: readonly number[]): number {
  return percentile(values, 50);
}

export function mean(values: readonly number[]): number {
  assertSamples(values, 'mean');
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

/**
 * Population standard deviation (divides by n, not n − 1): it describes the
 * take or run that was measured, not an estimate for a wider population. A
 * single sample has standard deviation 0.
 */
export function standardDeviation(values: readonly number[]): number {
  const m = mean(values);
  let ss = 0;
  for (const v of values) ss += (v - m) * (v - m);
  return Math.sqrt(ss / values.length);
}

export interface Summary {
  n: number;
  min: number;
  p1: number;
  p50: number;
  p99: number;
  max: number;
  mean: number;
  /** Population standard deviation. */
  sd: number;
}

export function summary(values: readonly number[]): Summary {
  assertSamples(values, 'summary');
  const s = sortedCopy(values);
  return {
    n: s.length,
    min: s[0]!,
    p1: percentileOfSorted(s, 1),
    p50: percentileOfSorted(s, 50),
    p99: percentileOfSorted(s, 99),
    max: s[s.length - 1]!,
    mean: mean(values),
    sd: standardDeviation(values),
  };
}

export interface Jitter {
  /** P50 of the absolute deviation, ms. */
  p50: number;
  /** P99 of the absolute deviation, ms. */
  p99: number;
  /** Largest absolute deviation, ms. */
  max: number;
}

/**
 * Jitter as P50/P99 of the absolute deviation (Core spec §4.4) of `values`
 * from `reference`. The reference defaults to the median of the values, which
 * is what Timing's interval jitter uses (each interval against the median
 * interval). For deviations that are already residuals (phase jitter after a
 * line fit, offsets from expected times), pass reference 0.
 */
export function jitter(values: readonly number[], reference?: number): Jitter {
  assertSamples(values, 'jitter');
  const ref = reference ?? median(values);
  const abs = sortedCopy(values.map((v) => Math.abs(v - ref)));
  return {
    p50: percentileOfSorted(abs, 50),
    p99: percentileOfSorted(abs, 99),
    max: abs[abs.length - 1]!,
  };
}
