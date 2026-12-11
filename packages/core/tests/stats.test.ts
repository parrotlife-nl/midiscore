import { describe, expect, it } from 'vitest';
import {
  tempoAccuracy,
  STATISTIC_EXPLANATIONS,
  clockJitter,
  drift,
  followSpread,
  intervalJitter,
  jitter,
  latencySpread,
  lineFit,
  mean,
  median,
  percentile,
  performanceSpread,
  standardDeviation,
  summary,
} from '@miditools/core';

/** Deterministic pseudo-random numbers (LCG) so property tests are repeatable. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

describe('percentile (linear interpolation between closest ranks)', () => {
  it('matches hand-computed values', () => {
    expect(percentile([1, 2, 3, 4], 50)).toBe(2.5);
    expect(percentile([1, 2, 3, 4], 25)).toBeCloseTo(1.75, 12);
    expect(percentile([1, 2, 3, 4], 0)).toBe(1);
    expect(percentile([1, 2, 3, 4], 100)).toBe(4);
    const hundred = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(hundred, 99)).toBeCloseTo(99.01, 10);
    expect(percentile(hundred, 1)).toBeCloseTo(1.99, 10);
  });

  it('does not depend on input order and leaves the input untouched', () => {
    const v = [4, 1, 3, 2];
    expect(percentile(v, 50)).toBe(2.5);
    expect(v).toEqual([4, 1, 3, 2]);
  });

  it('handles a single sample and ties', () => {
    expect(percentile([5], 0)).toBe(5);
    expect(percentile([5], 99)).toBe(5);
    expect(percentile([2, 2, 2, 8], 50)).toBe(2);
    expect(median([3, 3, 3])).toBe(3);
  });

  it('throws on empty input, non-finite values and p outside 0–100', () => {
    expect(() => percentile([], 50)).toThrow(RangeError);
    expect(() => percentile([1, Number.NaN], 50)).toThrow(RangeError);
    expect(() => percentile([1, Infinity], 50)).toThrow(RangeError);
    expect(() => percentile([1, 2], -1)).toThrow(RangeError);
    expect(() => percentile([1, 2], 100.5)).toThrow(RangeError);
  });

  it('is monotonic in p and stays within the sample range (property)', () => {
    const r = rng(42);
    for (let trial = 0; trial < 50; trial++) {
      const n = 1 + Math.floor(r() * 200);
      const v = Array.from({ length: n }, () => Math.round((r() * 40 - 20) * 10) / 10);
      const lo = Math.min(...v);
      const hi = Math.max(...v);
      let prev = -Infinity;
      for (let p = 0; p <= 100; p += 0.5) {
        const q = percentile(v, p);
        expect(q).toBeGreaterThanOrEqual(prev);
        expect(q).toBeGreaterThanOrEqual(lo);
        expect(q).toBeLessThanOrEqual(hi);
        prev = q;
      }
    }
  });

  it('shifts and scales with the data (property)', () => {
    const r = rng(7);
    const v = Array.from({ length: 77 }, () => r() * 10);
    for (const p of [1, 50, 99]) {
      expect(percentile(v.map((x) => 3 * x + 5), p)).toBeCloseTo(3 * percentile(v, p) + 5, 9);
    }
  });
});

describe('mean, standard deviation, summary', () => {
  it('matches hand-computed values', () => {
    expect(mean([1, 2, 3, 4])).toBe(2.5);
    expect(standardDeviation([1, 2, 3, 4])).toBeCloseTo(Math.sqrt(1.25), 12);
    expect(standardDeviation([7])).toBe(0);
    const s = summary([4, 2, 3, 1]);
    expect(s.n).toBe(4);
    expect(s.min).toBe(1);
    expect(s.max).toBe(4);
    expect(s.p1).toBeCloseTo(1.03, 12);
    expect(s.p50).toBe(2.5);
    expect(s.p99).toBeCloseTo(3.97, 12);
    expect(s.mean).toBe(2.5);
    expect(s.sd).toBeCloseTo(Math.sqrt(1.25), 12);
  });

  it('throws on empty input', () => {
    expect(() => mean([])).toThrow(RangeError);
    expect(() => standardDeviation([])).toThrow(RangeError);
    expect(() => summary([])).toThrow(RangeError);
  });
});

describe('jitter (P50/P99 of absolute deviation)', () => {
  it('defaults the reference to the median', () => {
    // deviations from 10: 0, 2, 2, 0, 10 → sorted 0, 0, 2, 2, 10
    const j = jitter([10, 12, 8, 10, 20]);
    expect(j.p50).toBe(2);
    expect(j.p99).toBeCloseTo(9.68, 12);
    expect(j.max).toBe(10);
  });

  it('takes an explicit reference for residuals', () => {
    expect(jitter([-1, 1, -3, 3], 0)).toEqual({ p50: 2, p99: expect.closeTo(3, 12), max: 3 });
  });

  it('throws on empty input', () => {
    expect(() => jitter([])).toThrow(RangeError);
  });
});

describe('lineFit (least squares)', () => {
  it('fits an exact line', () => {
    const f = lineFit([0, 1, 2, 3], [1, 3, 5, 7]);
    expect(f.slope).toBeCloseTo(2, 12);
    expect(f.intercept).toBeCloseTo(1, 12);
    expect(f.r2).toBe(1);
    for (const r of f.residuals) expect(r).toBeCloseTo(0, 12);
  });

  it('matches a hand-computed noisy fit', () => {
    const f = lineFit([0, 1, 2, 3], [1, 2, 2, 3]);
    expect(f.slope).toBeCloseTo(0.6, 12);
    expect(f.intercept).toBeCloseTo(1.1, 12);
    const expected = [-0.1, 0.3, -0.3, 0.1];
    f.residuals.forEach((r, i) => expect(r).toBeCloseTo(expected[i]!, 12));
    expect(f.r2).toBeCloseTo(0.9, 12);
  });

  it('gives r² = 1 for constant y', () => {
    const f = lineFit([0, 1, 2], [5, 5, 5]);
    expect(f.slope).toBe(0);
    expect(f.r2).toBe(1);
  });

  it('keeps precision with large timestamps over a long run', () => {
    const n = 86_000;
    const x = Array.from({ length: n }, (_, i) => i);
    const y = x.map((i) => 3.6e7 + (500 / 24) * i);
    const f = lineFit(x, y);
    expect(f.slope).toBeCloseTo(500 / 24, 9);
    expect(Math.max(...f.residuals.map(Math.abs))).toBeLessThan(1e-6);
  });

  it('throws on too few points, equal x and length mismatch', () => {
    expect(() => lineFit([1], [1])).toThrow(RangeError);
    expect(() => lineFit([2, 2, 2], [1, 2, 3])).toThrow(RangeError);
    expect(() => lineFit([1, 2], [1])).toThrow(RangeError);
    expect(() => lineFit([], [])).toThrow(RangeError);
  });
});

describe('measurement statistics (Core spec §4.4)', () => {
  it('performance spread: sd after removing the mean, mean as push/pull', () => {
    const s = performanceSpread([-10, 0, 10, 20]);
    expect(s.pushPull).toBe(5);
    expect(s.spread).toBeCloseTo(Math.sqrt(125), 12);
    // A constant late offset is push/pull, not spread.
    const late = performanceSpread([15, 15, 15]);
    expect(late.pushPull).toBe(15);
    expect(late.spread).toBe(0);
  });

  it('interval jitter: intervals against the median interval', () => {
    const j = intervalJitter([0, 20, 41, 60, 80]); // intervals 20, 21, 19, 20
    expect(j.n).toBe(4);
    expect(j.medianInterval).toBe(20);
    expect(j.p50).toBe(0.5);
    expect(j.p99).toBeCloseTo(1, 12);
    expect(j.max).toBe(1);
    expect(() => intervalJitter([5])).toThrow(RangeError);
  });

  it('clock jitter: a perfect 120 BPM clock', () => {
    const times = Array.from({ length: 2400 }, (_, i) => 1000 + (500 / 24) * i);
    const c = clockJitter(times);
    expect(c.bpm).toBeCloseTo(120, 9);
    expect(c.msPerPulse).toBeCloseTo(500 / 24, 9);
    expect(c.p99).toBeCloseTo(0, 6);
  });

  it('clock jitter: hand-computed phase residuals', () => {
    // Fit through 0..3: slope 20.2, intercept −0.3; residuals −0.2, 0.6, −0.6, 0.2.
    const c = clockJitter([-0.5, 20.5, 39.5, 60.5]);
    expect(c.msPerPulse).toBeCloseTo(20.2, 12);
    [-0.2, 0.6, -0.6, 0.2].forEach((r, i) => expect(c.residuals[i]).toBeCloseTo(r, 12));
    expect(c.p50).toBeCloseTo(0.4, 12);
    expect(c.p99).toBeCloseTo(0.6, 12);
    expect(c.max).toBeCloseTo(0.6, 12);
  });

  it('clock jitter: pulse numbers keep a dropped pulse from becoming jitter', () => {
    const withNumbers = clockJitter([0, 20, 60, 80], [0, 1, 3, 4]);
    expect(withNumbers.p99).toBeCloseTo(0, 9);
    expect(clockJitter([0, 20, 60, 80]).p99).toBeGreaterThan(1);
  });

  it('follow spread: P99 − P1, median offset, sd', () => {
    const f = followSpread([5, 1, 4, 2, 3]);
    expect(f.offset).toBe(3);
    expect(f.spread).toBeCloseTo(4.96 - 1.04, 12);
    expect(f.sd).toBeCloseTo(Math.SQRT2, 12);
  });

  it('latency spread: P99 − median', () => {
    const l = latencySpread([2, 10, 3, 2]);
    expect(l.median).toBe(2.5);
    expect(l.p99).toBeCloseTo(9.79, 12);
    expect(l.spread).toBeCloseTo(7.29, 12);
    expect(l.min).toBe(2);
    expect(l.max).toBe(10);
  });

  it('drift: mean offset and trend in ms per minute', () => {
    const d = drift([0, 60_000, 120_000], [1, 3, 5]);
    expect(d.meanOffset).toBe(3);
    expect(d.trendMsPerMinute).toBeCloseTo(2, 12);
    expect(d.sd).toBeCloseTo(Math.sqrt(8 / 3), 12);
  });

  it('every measurement statistic throws on empty input', () => {
    expect(() => performanceSpread([])).toThrow(RangeError);
    expect(() => intervalJitter([])).toThrow(RangeError);
    expect(() => clockJitter([])).toThrow(RangeError);
    expect(() => followSpread([])).toThrow(RangeError);
    expect(() => latencySpread([])).toThrow(RangeError);
    expect(() => drift([], [])).toThrow(RangeError);
  });

  it('every statistic has a one-line explanation', () => {
    for (const [id, text] of Object.entries(STATISTIC_EXPLANATIONS)) {
      expect(text.length, id).toBeGreaterThan(10);
      expect(text, id).not.toContain('\n');
    }
  });
});

describe('tempoAccuracy', () => {
  it('measures a clock 0.2% slow at 120 BPM as +2000 ppm', () => {
    const pulse = (60000 / (120 * 24)) * 1.002;
    const r = tempoAccuracy(Array.from({ length: 1000 }, (_, i) => 5000 + i * pulse), 120);
    expect(r.ppm).toBeCloseTo(2000, 3);
    expect(r.bpm).toBeCloseTo(120 / 1.002, 6);
    expect(r.withinReference).toBe(false);
  });
  it('flags deviations below the computer clock accuracy', () => {
    const pulse = (60000 / (120 * 24)) * (1 + 20e-6);
    expect(tempoAccuracy(Array.from({ length: 500 }, (_, i) => i * pulse), 120).withinReference).toBe(true);
  });
});

