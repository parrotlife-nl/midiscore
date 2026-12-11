// Pure statistics for the spike. No DOM, so they run in vitest under node.
// Percentiles are over all samples with no smoothing (Core spec §4.4).

export interface Summary {
  n: number;
  min: number | null;
  p1: number | null;
  p50: number | null;
  p99: number | null;
  max: number | null;
  mean: number | null;
  sd: number | null;
}

/** Linear-interpolated percentile of an ascending-sorted array; p in [0, 100]. */
export function percentileSorted(sorted: ArrayLike<number>, p: number): number | null {
  const n = sorted.length;
  if (n === 0) return null;
  if (n === 1) return sorted[0];
  const rank = (Math.min(100, Math.max(0, p)) / 100) * (n - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (rank - lo);
}

export function percentile(values: ArrayLike<number>, p: number): number | null {
  return percentileSorted(sortedCopy(values), p);
}

export function median(values: ArrayLike<number>): number | null {
  return percentile(values, 50);
}

function sortedCopy(values: ArrayLike<number>): Float64Array {
  return Float64Array.from(values).sort();
}

/** Rounded to microseconds so the JSON stays readable. */
export function round(v: number | null, digits = 3): number | null {
  if (v === null || !Number.isFinite(v)) return null;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

export function summarize(values: ArrayLike<number>): Summary {
  const s = sortedCopy(values);
  const n = s.length;
  if (n === 0) return { n: 0, min: null, p1: null, p50: null, p99: null, max: null, mean: null, sd: null };
  let sum = 0;
  for (let i = 0; i < n; i++) sum += s[i];
  const mean = sum / n;
  let sq = 0;
  for (let i = 0; i < n; i++) sq += (s[i] - mean) ** 2;
  // Sample standard deviation; a single sample has none.
  const sd = n > 1 ? Math.sqrt(sq / (n - 1)) : null;
  return {
    n,
    min: round(s[0]),
    p1: round(percentileSorted(s, 1)),
    p50: round(percentileSorted(s, 50)),
    p99: round(percentileSorted(s, 99)),
    max: round(s[n - 1]),
    mean: round(mean),
    sd: round(sd),
  };
}

/** Jitter as P50/P99 of the absolute deviation from the median (Core spec §4.4). */
export function jitter(values: ArrayLike<number>): { median: number | null; p50: number | null; p99: number | null } {
  const m = median(values);
  if (m === null) return { median: null, p50: null, p99: null };
  const dev = Array.from(values, (v) => Math.abs(v - m));
  return { median: round(m), p50: round(percentile(dev, 50)), p99: round(percentile(dev, 99)) };
}

export interface LineFit {
  n: number;
  slope: number | null;
  intercept: number | null;
  residuals: number[];
}

/** Ordinary least squares y = intercept + slope·x. */
export function lineFit(xs: ArrayLike<number>, ys: ArrayLike<number>): LineFit {
  const n = Math.min(xs.length, ys.length);
  if (n < 2) return { n, slope: null, intercept: null, residuals: [] };
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) {
    mx += xs[i];
    my += ys[i];
  }
  mx /= n;
  my /= n;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    sxx += (xs[i] - mx) ** 2;
    sxy += (xs[i] - mx) * (ys[i] - my);
  }
  if (sxx === 0) return { n, slope: null, intercept: null, residuals: [] };
  const slope = sxy / sxx;
  const intercept = my - slope * mx;
  const residuals: number[] = [];
  for (let i = 0; i < n; i++) residuals.push(ys[i] - (intercept + slope * xs[i]));
  return { n, slope, intercept, residuals };
}

/**
 * Stamping granularity: the smallest gap between the distinct sub-millisecond parts of the timestamps.
 * Gaps between events say how far apart the notes were sent; only the fractions show how finely they are stamped.
 * null when every stamp is a whole millisecond (granularity 1 ms or coarser).
 */
export function fractionStep(values: ArrayLike<number>): number | null {
  const fr = [...new Set(Array.from(values, (v) => Math.round((v - Math.floor(v)) * 1e6)))].sort((a, b) => a - b);
  if (fr.length < 2) return null;
  let min = 1e6 - fr[fr.length - 1] + fr[0];
  for (let i = 1; i < fr.length; i++) min = Math.min(min, fr[i] - fr[i - 1]);
  return min / 1e6;
}

/** Successive differences of an ordered series. */
export function diffs(values: ArrayLike<number>): number[] {
  const out: number[] = [];
  for (let i = 1; i < values.length; i++) out.push(values[i] - values[i - 1]);
  return out;
}

export interface StepReport {
  samples: number;
  distinctValues: number;
  /** Smallest positive difference between two distinct values: the clock's visible resolution. */
  minStep: number | null;
  /** Most common non-zero steps between consecutive samples, largest count first. */
  commonSteps: { step: number; count: number }[];
  zeroSteps: number;
}

/** Resolution of a clock from consecutive samples (or any set of timestamps). */
export function stepReport(samples: ArrayLike<number>, sortFirst = false): StepReport {
  const arr = sortFirst ? Array.from(sortedCopy(samples)) : Array.from(samples);
  const distinct = new Set(arr);
  const counts = new Map<number, number>();
  let zero = 0;
  let minStep = Infinity;
  for (let i = 1; i < arr.length; i++) {
    const d = arr[i] - arr[i - 1];
    if (d === 0) {
      zero++;
      continue;
    }
    if (d > 0 && d < minStep) minStep = d;
    // Group steps at nanosecond precision so float noise doesn't split one step into many.
    const key = Math.round(d * 1e6) / 1e6;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const commonSteps = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([step, count]) => ({ step: round(step, 6) as number, count }));
  return {
    samples: arr.length,
    distinctValues: distinct.size,
    minStep: Number.isFinite(minStep) ? round(minStep, 6) : null,
    commonSteps,
    zeroSteps: zero,
  };
}

/** How many distinct sub-millisecond parts the timestamps have; 1 means whole milliseconds only. */
export function fractionReport(values: ArrayLike<number>): { distinctFractions: number; allWholeMs: boolean } {
  const fr = new Set<number>();
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    fr.add(Math.round((v - Math.floor(v)) * 1e6));
  }
  return { distinctFractions: fr.size, allWholeMs: fr.size <= 1 && (fr.has(0) || fr.size === 0) };
}

export interface MatchResult {
  /** received − scheduled for each matched event, in send order. */
  deltas: number[];
  /** Index of the scheduled event each delta belongs to. */
  matchedIndex: number[];
  lost: number;
  duplicates: number;
  latencyEstimate: number | null;
}

/**
 * Pairs received timestamps with the scheduled (or sent) times they belong to.
 * Probe messages carry no id, so each reception goes to the scheduled time nearest to
 * (received − typical latency); the typical latency comes from the first pairs in order.
 * Robust while jitter stays below half the spacing between events.
 */
export function matchToSchedule(scheduled: ArrayLike<number>, received: ArrayLike<number>): MatchResult {
  const ns = scheduled.length;
  const nr = received.length;
  if (ns === 0 || nr === 0) {
    return { deltas: [], matchedIndex: [], lost: ns, duplicates: 0, latencyEstimate: null };
  }
  const head = Math.min(20, ns, nr);
  const first: number[] = [];
  for (let i = 0; i < head; i++) first.push(received[i] - scheduled[i]);
  const lat = median(first) as number;
  const taken = new Uint8Array(ns);
  const byIndex = new Map<number, number>();
  let duplicates = 0;
  let j = 0;
  for (let i = 0; i < nr; i++) {
    const target = received[i] - lat;
    // Scheduled times are ascending, so a moving pointer finds the nearest one in O(n).
    while (j + 1 < ns && Math.abs(scheduled[j + 1] - target) <= Math.abs(scheduled[j] - target)) j++;
    if (taken[j]) {
      duplicates++;
      continue;
    }
    taken[j] = 1;
    byIndex.set(j, received[i] - scheduled[j]);
  }
  const matchedIndex = [...byIndex.keys()].sort((a, b) => a - b);
  const deltas = matchedIndex.map((k) => byIndex.get(k) as number);
  return { deltas, matchedIndex, lost: ns - matchedIndex.length, duplicates, latencyEstimate: round(lat) };
}

export interface IntervalReport {
  intervals: Summary;
  expected: number;
  /** Intervals longer than twice the expected one. */
  gaps: number;
  longestGap: number | null;
  /** Pulses that should have arrived inside long intervals but didn't. */
  missed: number;
}

/** Interval analysis of a pulse train (e.g. MIDI clock at 24 per quarter). */
export function intervalAnalysis(timestamps: ArrayLike<number>, expected: number): IntervalReport {
  return analyzeIntervals(diffs(timestamps), expected);
}

/** Same as intervalAnalysis, for intervals already split (e.g. by visible and hidden time). */
export function analyzeIntervals(iv: number[], expected: number): IntervalReport {
  let gaps = 0;
  let missed = 0;
  let longest = 0;
  for (const d of iv) {
    if (d > 2 * expected) gaps++;
    if (d > 1.5 * expected) missed += Math.round(d / expected) - 1;
    if (d > longest) longest = d;
  }
  return {
    intervals: summarize(iv),
    expected: round(expected) as number,
    gaps,
    longestGap: iv.length ? round(longest) : null,
    missed,
  };
}

/** Frame-interval analysis for requestAnimationFrame timestamps. */
export function frameAnalysis(timestamps: ArrayLike<number>): {
  frames: number;
  intervals: Summary;
  /** Estimated from the shortest regular frame interval. */
  refreshHz: number | null;
  dropped: number;
  missedFrames: number;
} {
  const iv = diffs(timestamps);
  // The 10th percentile, not the median, is the refresh period: a browser that skips every
  // other frame would otherwise look like a healthy 30 Hz screen.
  const med = percentile(iv, 10);
  let dropped = 0;
  let missedFrames = 0;
  if (med !== null && med > 0) {
    for (const d of iv) {
      if (d > 1.5 * med) {
        dropped++;
        missedFrames += Math.max(1, Math.round(d / med) - 1);
      }
    }
  }
  return {
    frames: timestamps.length,
    intervals: summarize(iv),
    refreshHz: med ? round(1000 / med, 1) : null,
    dropped,
    missedFrames,
  };
}
