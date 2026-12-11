import { describe, expect, it } from 'vitest';
import {
  COMBINED_MEASUREMENTS,
  FLAM_WINDOW_MS,
  GRADES,
  GRADE_WINDOWS,
  RETRIGGER_FILTER_MS,
  STATISTIC_EXPLANATIONS,
  STRICTNESS,
  THRESHOLDS,
  VERDICTS,
  VERDICT_EXPLANATIONS,
  gradeForOffset,
  verdict,
  worstVerdict,
  type Grade,
  type MeasurementId,
  type Verdict,
} from '@miditools/core';

const fine = { samples: 10_000, precisionFloorMs: 0.005 };

describe('threshold table', () => {
  it('every row is well formed', () => {
    for (const [key, row] of Object.entries(THRESHOLDS)) {
      expect(row.id).toBe(key);
      expect(row.tightUpper).toBeGreaterThan(0);
      expect(row.acceptableUpper).toBeGreaterThan(row.tightUpper);
      expect(Number.isInteger(row.minSamples) && row.minSamples >= 1).toBe(true);
      expect(row.usedBy.length).toBeGreaterThan(0);
      expect(row.explanation.length).toBeGreaterThan(10);
      expect(STATISTIC_EXPLANATIONS[row.statistic]).toBeTruthy();
    }
  });

  it('combined measurements refer to existing rows', () => {
    for (const ids of Object.values(COMBINED_MEASUREMENTS)) {
      for (const id of ids) expect(THRESHOLDS[id]).toBeDefined();
    }
  });

  it('carries the numbers from the proposals', () => {
    expect([THRESHOLDS['clock-jitter'].tightUpper, THRESHOLDS['clock-jitter'].acceptableUpper]).toEqual([1, 3]);
    expect(THRESHOLDS['clock-jitter'].minSamples).toBe(1000);
    expect(THRESHOLDS['clock-jitter-live']).toMatchObject({ statistic: 'clock-jitter', tightUpper: 1, acceptableUpper: 3, minSamples: 240, usedBy: ['Analyzer'] });
    expect([THRESHOLDS['performance-spread'].tightUpper, THRESHOLDS['performance-spread'].acceptableUpper]).toEqual([15, 30]);
    expect(THRESHOLDS['latency-spread'].minSamples).toBe(200);
  });
});

describe('verdict', () => {
  it('reads the scale with inclusive bounds', () => {
    expect(verdict('clock-jitter', 0.6, fine).verdict).toBe('tight');
    expect(verdict('clock-jitter', 1, fine).verdict).toBe('tight');
    expect(verdict('clock-jitter', 1.01, fine).verdict).toBe('acceptable');
    expect(verdict('clock-jitter', 3, fine).verdict).toBe('acceptable');
    expect(verdict('clock-jitter', 3.01, fine).verdict).toBe('loose');
    expect(verdict('performance-spread', 15, fine).verdict).toBe('tight');
    expect(verdict('performance-spread', 20, fine).verdict).toBe('acceptable');
    expect(verdict('performance-spread', 31, fine).verdict).toBe('loose');
  });

  it('names the number it is based on', () => {
    const r = verdict('clock-jitter', 0.6, fine);
    expect(r.reason).toContain('0.6 ms');
    expect(r.reason).toContain('1 ms');
    expect(r.provisional).toBeUndefined();
  });

  it('is short below the row minimum, keeping the provisional word', () => {
    const r = verdict('clock-jitter', 0.5, { samples: 999, precisionFloorMs: 0.005 });
    expect(r.verdict).toBe('short');
    expect(r.provisional).toBe('tight');
    expect(r.reason).toContain('999 of 1000');
    expect(verdict('clock-jitter', 0.5, { samples: 1000, precisionFloorMs: 0.005 }).verdict).toBe('tight');
  });

  it("can't tell when the floor is over half the tight bound and the value is not clearly loose", () => {
    const r = verdict('clock-jitter', 0.8, { samples: 5000, precisionFloorMs: 1 });
    expect(r.verdict).toBe('cant-tell');
    expect(r.provisional).toBe('tight');
    expect(r.between).toEqual(['tight', 'acceptable']);
    // Timing §17 case: a coarse 1 ms floor must read can't tell.
    expect(verdict('latency-spread', 0.3, { samples: 500, precisionFloorMs: 1 }).verdict).toBe('cant-tell');
    // Near the loose bound, a coarse floor cannot separate acceptable from loose either.
    expect(verdict('clock-jitter', 3.5, { samples: 5000, precisionFloorMs: 1 }).between).toEqual(['acceptable', 'loose']);
  });

  it('keeps a clearly loose value loose under a coarse floor', () => {
    expect(verdict('clock-jitter', 5, { samples: 5000, precisionFloorMs: 1 }).verdict).toBe('loose');
  });

  it('decides normally when the floor is exactly half the tight bound', () => {
    expect(verdict('clock-jitter', 0.8, { samples: 5000, precisionFloorMs: 0.5 }).verdict).toBe('tight');
  });

  it("checks can't tell before short", () => {
    const r = verdict('clock-jitter', 0.8, { samples: 10, precisionFloorMs: 1 });
    expect(r.verdict).toBe('cant-tell');
    expect(r.reason).toContain('10 of 1000');
  });

  it('ignores the floor for a trend fitted over minutes', () => {
    expect(verdict('drift-trend', 0.5, { samples: 1200, precisionFloorMs: 16.7 }).verdict).toBe('tight');
  });

  it('judges the magnitude on absolute rows', () => {
    const r = verdict('drift-offset', -4, fine);
    expect(r.verdict).toBe('acceptable');
    expect(r.reason).toContain('-4 ms');
    expect(verdict('drift-trend', -6, fine).verdict).toBe('loose');
    // Performance spread is not absolute, but a standard deviation is never negative anyway.
    expect(THRESHOLDS['performance-spread'].absolute).toBe(false);
  });

  it('forces loose for counted faults', () => {
    const r = verdict('clock-jitter', 0.2, { ...fine, forcedLoose: '2 dropped pulses' });
    expect(r.verdict).toBe('loose');
    expect(r.reason).toContain('2 dropped pulses');
  });

  it('throws on bad input', () => {
    expect(() => verdict('clock-jitter', Number.NaN, fine)).toThrow(RangeError);
    expect(() => verdict('clock-jitter', 1, { samples: -1, precisionFloorMs: 0 })).toThrow(RangeError);
    expect(() => verdict('clock-jitter', 1, { samples: 1, precisionFloorMs: Number.NaN })).toThrow(RangeError);
    expect(() => verdict('nope' as MeasurementId, 1, fine)).toThrow(RangeError);
  });

  it('every result word is one of the closed set', () => {
    for (const id of Object.keys(THRESHOLDS) as MeasurementId[]) {
      for (const v of [0, 0.5, 2, 4, 10, 40]) {
        for (const floor of [0, 0.6, 2]) {
          for (const samples of [1, 100_000]) {
            expect(VERDICTS).toContain(verdict(id, v, { samples, precisionFloorMs: floor }).verdict);
          }
        }
      }
    }
  });
});

describe('worstVerdict (the worse number decides)', () => {
  const r = (v: Verdict) => ({ verdict: v, reason: v });
  it('orders tight < acceptable < short < cant-tell < loose', () => {
    expect(worstVerdict([r('tight'), r('acceptable')]).verdict).toBe('acceptable');
    expect(worstVerdict([r('tight'), r('short')]).verdict).toBe('short');
    expect(worstVerdict([r('short'), r('cant-tell')]).verdict).toBe('cant-tell');
    expect(worstVerdict([r('cant-tell'), r('loose')]).verdict).toBe('loose');
    expect(() => worstVerdict([])).toThrow(RangeError);
  });

  it('combines round-trip latency', () => {
    const results = COMBINED_MEASUREMENTS['round-trip-latency'].map((id, i) => verdict(id, [2.5, 2][i]!, fine));
    expect(worstVerdict(results).verdict).toBe('acceptable');
  });
});

describe('verdict and grade words are closed sets', () => {
  it('lists every word with an explanation', () => {
    expect([...VERDICTS]).toEqual(['tight', 'acceptable', 'loose', 'cant-tell', 'short']);
    for (const v of VERDICTS) expect(VERDICT_EXPLANATIONS[v]).toBeTruthy();
    expect([...GRADES]).toEqual(['on', 'close', 'off', 'missed', 'extra']);
  });

  it('rejects other words at compile time', () => {
    // @ts-expect-error a tool may not add its own verdict word
    const v: Verdict = 'perfect';
    // @ts-expect-error a tool may not add its own grade word
    const g: Grade = 'great';
    expect([v, g]).toHaveLength(2);
  });
});

describe('Practice grades', () => {
  it('grades by absolute offset at Normal strictness', () => {
    expect(gradeForOffset(0)).toBe('on');
    expect(gradeForOffset(20)).toBe('on');
    expect(gradeForOffset(-20.01)).toBe('close');
    expect(gradeForOffset(45)).toBe('close');
    expect(gradeForOffset(-90)).toBe('off');
    expect(gradeForOffset(91)).toBe('missed');
  });

  it('scales the windows with strictness', () => {
    expect(gradeForOffset(12, 'strict')).toBe('on');
    expect(gradeForOffset(12.5, 'strict')).toBe('close');
    expect(gradeForOffset(30, 'relaxed')).toBe('on');
    expect(gradeForOffset(135, 'relaxed')).toBe('off');
    expect(STRICTNESS.strict * GRADE_WINDOWS[0]!.upperMs).toBe(12);
  });

  it('has widening windows with falling credit', () => {
    for (let i = 1; i < GRADE_WINDOWS.length; i++) {
      expect(GRADE_WINDOWS[i]!.upperMs).toBeGreaterThan(GRADE_WINDOWS[i - 1]!.upperMs);
      expect(GRADE_WINDOWS[i]!.credit).toBeLessThan(GRADE_WINDOWS[i - 1]!.credit);
    }
  });

  it('throws on a non-finite offset', () => {
    expect(() => gradeForOffset(Number.NaN)).toThrow(RangeError);
  });
});

describe('close hits (Core spec §4.4)', () => {
  it('keeps the retrigger filter below the flam window', () => {
    expect(RETRIGGER_FILTER_MS).toBe(8);
    expect(FLAM_WINDOW_MS.lower).toBe(10);
    expect(RETRIGGER_FILTER_MS).toBeLessThan(FLAM_WINDOW_MS.lower);
    expect(FLAM_WINDOW_MS.lower).toBeLessThan(FLAM_WINDOW_MS.upper);
  });
});

describe('tempo accuracy and clock stability (Timing §8)', () => {
  it('has the Timing row in ppm', () => {
    expect(THRESHOLDS['tempo-accuracy']).toMatchObject({ unit: 'ppm', tightUpper: 100, acceptableUpper: 1000, absolute: true, precisionApplies: false });
    expect(COMBINED_MEASUREMENTS['clock-stability']).toEqual(['clock-jitter', 'tempo-accuracy']);
  });
  it('judges a clock 0.2% slow as loose, regardless of sign', () => {
    expect(verdict('tempo-accuracy', 2000, fine).verdict).toBe('loose');
    expect(verdict('tempo-accuracy', -2000, fine).verdict).toBe('loose');
    expect(verdict('tempo-accuracy', -80, fine).verdict).toBe('tight');
  });
});

describe("can't tell only when the floor could change the word", () => {
  it('a tiny value under a coarse floor that stays tight either way is tight', () => {
    // performance spread: tight ≤ 15 ms; floor 10 ms > 7.5 but 1 ± 10 stays tight.
    expect(verdict('performance-spread', 1, { samples: 100, precisionFloorMs: 10 }).verdict).toBe('tight');
  });
  it('a value near the bound with a coarse floor is cant-tell', () => {
    expect(verdict('clock-jitter', 1.2, { samples: 10_000, precisionFloorMs: 1 }).verdict).toBe('cant-tell');
  });
});

describe('live clock stability for Analyzer (#7)', () => {
  it('has tempo-accuracy-live next to clock-jitter-live', () => {
    expect(THRESHOLDS['tempo-accuracy-live']).toMatchObject({ statistic: 'tempo-accuracy', unit: 'ppm', tightUpper: 100, acceptableUpper: 1000, minSamples: 240, usedBy: ['Analyzer'] });
    expect(COMBINED_MEASUREMENTS['clock-stability-live']).toEqual(['clock-jitter-live', 'tempo-accuracy-live']);
  });
  it('is not short after 240 pulses', () => {
    expect(verdict('tempo-accuracy-live', 50, { samples: 240, precisionFloorMs: 0.005 }).verdict).toBe('tight');
    expect(verdict('tempo-accuracy-live', 50, { samples: 239, precisionFloorMs: 0.005 }).verdict).toBe('short');
  });
  it('reads clock jitter 0.1 ms with a 0.6 ms floor as tight (reviewer case)', () => {
    expect(verdict('clock-jitter', 0.1, { samples: 10_000, precisionFloorMs: 0.6 }).verdict).toBe('tight');
  });
});

