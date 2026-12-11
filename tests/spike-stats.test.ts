import { describe, expect, it } from 'vitest';
import { parseBrowser } from '../spike/browser';
import {
  analyzeIntervals,
  fractionReport,
  fractionStep,
  frameAnalysis,
  intervalAnalysis,
  jitter,
  lineFit,
  matchToSchedule,
  percentile,
  stepReport,
  summarize,
} from '../spike/stats';

describe('percentile', () => {
  it('interpolates linearly between ranks', () => {
    const v = [5, 1, 4, 2, 3];
    expect(percentile(v, 0)).toBe(1);
    expect(percentile(v, 50)).toBe(3);
    expect(percentile(v, 100)).toBe(5);
    expect(percentile(v, 25)).toBe(2);
    expect(percentile([0, 10], 99)).toBeCloseTo(9.9);
  });

  it('handles empty and single-sample input', () => {
    expect(percentile([], 50)).toBeNull();
    expect(percentile([7], 99)).toBe(7);
  });
});

describe('summarize', () => {
  it('gives min, percentiles, max, mean and sample sd', () => {
    const s = summarize([1, 2, 3, 4]);
    expect(s).toMatchObject({ n: 4, min: 1, max: 4, mean: 2.5, p50: 2.5 });
    expect(s.sd).toBeCloseTo(1.291, 3);
  });

  it('is all null without samples', () => {
    expect(summarize([])).toEqual({ n: 0, min: null, p1: null, p50: null, p99: null, max: null, mean: null, sd: null });
  });
});

describe('jitter', () => {
  it('is P50/P99 of absolute deviation from the median', () => {
    const j = jitter([10, 10, 10, 11, 9, 14]);
    expect(j.median).toBe(10);
    expect(j.p50).toBe(0.5);
    expect(j.p99).toBeCloseTo(3.85, 2);
  });
});

describe('lineFit', () => {
  it('recovers slope and intercept of an exact line', () => {
    const xs = [0, 1, 2, 3, 4];
    const f = lineFit(xs, xs.map((x) => 2 + 0.5 * x));
    expect(f.slope).toBeCloseTo(0.5);
    expect(f.intercept).toBeCloseTo(2);
    f.residuals.forEach((r) => expect(Math.abs(r)).toBeLessThan(1e-9));
  });

  it('refuses degenerate input', () => {
    expect(lineFit([1], [1]).slope).toBeNull();
    expect(lineFit([2, 2, 2], [1, 2, 3]).slope).toBeNull();
  });
});

describe('stepReport and fractionReport', () => {
  it('finds the smallest clock step and counts repeats', () => {
    const r = stepReport([0, 0, 0.1, 0.1, 0.2, 0.3, 0.5]);
    expect(r.minStep).toBeCloseTo(0.1);
    expect(r.zeroSteps).toBe(2);
    expect(r.distinctValues).toBe(5);
    expect(r.commonSteps[0].step).toBeCloseTo(0.1);
  });

  it('sees whole-millisecond timestamps', () => {
    expect(fractionReport([1, 2, 5]).allWholeMs).toBe(true);
    expect(fractionReport([1, 2.25, 5.5])).toEqual({ distinctFractions: 3, allWholeMs: false });
  });
});

describe('matchToSchedule', () => {
  const scheduled = Array.from({ length: 100 }, (_, i) => 1000 + i * 25);

  it('pairs each arrival with its scheduled time', () => {
    const received = scheduled.map((t, i) => t + 3 + (i % 2 ? 0.2 : -0.2));
    const m = matchToSchedule(scheduled, received);
    expect(m.lost).toBe(0);
    expect(m.duplicates).toBe(0);
    expect(m.latencyEstimate).toBeCloseTo(3, 0);
    expect(m.deltas.every((d) => Math.abs(d - 3) < 0.3)).toBe(true);
  });

  it('counts lost and doubled events without shifting the rest', () => {
    const received = scheduled.map((t) => t + 3).filter((_, i) => i !== 50 && i !== 70);
    received.splice(10, 0, scheduled[10] + 3.1);
    const m = matchToSchedule(scheduled, received);
    expect(m.lost).toBe(2);
    expect(m.duplicates).toBe(1);
    expect(m.deltas.every((d) => Math.abs(d - 3) < 0.2)).toBe(true);
  });

  it('reports everything lost when nothing arrives', () => {
    expect(matchToSchedule(scheduled, []).lost).toBe(100);
  });
});

describe('interval analysis', () => {
  const pulse = 60000 / 120 / 24;

  it('finds gaps and missed pulses in a clock', () => {
    const ts: number[] = [];
    for (let i = 0; i < 100; i++) if (i < 40 || i > 42) ts.push(i * pulse);
    const r = intervalAnalysis(ts, pulse);
    expect(r.gaps).toBe(1);
    expect(r.missed).toBe(3);
    expect(r.longestGap).toBeCloseTo(4 * pulse, 2);
    expect(r.intervals.p50).toBeCloseTo(pulse, 2);
  });

  it('accepts pre-split intervals', () => {
    expect(analyzeIntervals([pulse, pulse, 3 * pulse], pulse)).toMatchObject({ gaps: 1, missed: 2 });
  });
});

describe('frameAnalysis', () => {
  it('detects the refresh rate and late frames', () => {
    const ts: number[] = [];
    let t = 0;
    for (let i = 0; i < 120; i++) {
      t += i === 60 ? 50 : 1000 / 60;
      ts.push(t);
    }
    const f = frameAnalysis(ts);
    expect(f.refreshHz).toBeCloseTo(60, 0);
    expect(f.dropped).toBe(1);
    expect(f.missedFrames).toBe(2);
  });
});

describe('parseBrowser', () => {
  it('tells Edge, Chrome, Firefox and Safari apart', () => {
    expect(parseBrowser('Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.70').name).toBe('Edge');
    expect(parseBrowser('Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36')).toEqual({ name: 'Chrome', version: '131.0.0.0' });
    expect(parseBrowser('Mozilla/5.0 (Windows NT 10.0; rv:133.0) Gecko/20100101 Firefox/133.0').name).toBe('Firefox');
    expect(parseBrowser('Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/18.2 Safari/605.1.15')).toEqual({ name: 'Safari', version: '18.2' });
  });
});

describe('fractionStep', () => {
  it('finds the stamping granularity, not the gap between notes', () => {
    // Notes ~5–30 ms apart, stamped to 0.1 ms.
    expect(fractionStep([100.1, 107.3, 131.6, 140.0, 165.2])).toBeCloseTo(0.1, 6);
  });
  it('wraps around the millisecond', () => {
    expect(fractionStep([10.95, 21.05])).toBeCloseTo(0.1, 6);
  });
  it('is null for whole milliseconds', () => {
    expect(fractionStep([10, 25, 31])).toBeNull();
  });
});
