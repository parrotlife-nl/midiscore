import { describe, expect, it } from 'vitest';
import { voiceTiming, type TimedOnset } from '@miditools/core';

const BEAT = 500;
/** Onsets at these positions within each beat, over `beats` beats, each moved by `ms`. */
const onsets = (inBeat: number[], beats = 16, ms = 0): TimedOnset[] =>
  Array.from({ length: beats }, (_, b) => inBeat.map((p) => ({ pos: b + p + ms / BEAT, beatMs: BEAT }))).flat();

describe('voiceTiming: swing on a ms timeline', () => {
  it('straight 16ths are 50 % on the 16th grid, on time', () => {
    const r = voiceTiming(onsets([0, 0.25, 0.5, 0.75]), 1);
    expect(r).toMatchObject({ swingPct: 50, swingGrid: '16th' });
    expect(r.offsetMs).toBeCloseTo(0, 6);
    expect(r.spreadMs).toBeCloseTo(0, 6);
  });

  it('16th pairs at 60 % of the pair', () => {
    const r = voiceTiming(onsets([0, 0.3, 0.5, 0.8]), 1);
    expect(r.swingGrid).toBe('16th');
    expect(r.swingPct).toBeCloseTo(60, 6);
    expect(r.offsetMs).toBeCloseTo(0, 6);
  });

  it.each([[0.58], [0.62], [0.66], [0.7]])('8th pairs at %f of the beat when only off-beat 8ths are played', (off) => {
    const r = voiceTiming(onsets([0, off]), 1);
    expect(r.swingGrid).toBe('8th');
    expect(r.swingPct).toBeCloseTo(off * 100, 6);
  });

  it('straight 8ths are 50 % on the 8th grid', () => {
    const r = voiceTiming(onsets([0, 0.5]), 1);
    expect(r).toMatchObject({ swingPct: 50, swingGrid: '8th' });
    expect(r.offsetMs).toBeCloseTo(0, 6);
  });

  it('only on-beat notes read as straight 16ths, nothing pulling a pair apart', () => {
    expect(voiceTiming(onsets([0]), 1)).toMatchObject({ swingPct: 50, swingGrid: '16th' });
  });

  it('an exact 2:1 triplet swing is 8th pairs at 66.67 %, on time', () => {
    const r = voiceTiming(onsets([0, 2 / 3]), 1);
    expect(r.swingGrid).toBe('8th');
    expect(r.swingPct).toBeCloseTo(200 / 3, 9);
    expect(r.offsetMs).toBeCloseTo(0, 9);
    expect(r.spreadMs).toBeCloseTo(0, 9);
  });

  it('a hard 16th swing is still a 16th swing', () => {
    const r = voiceTiming(onsets([0, 0.35, 0.5, 0.85]), 1);
    expect(r.swingGrid).toBe('16th');
    expect(r.swingPct).toBeCloseTo(70, 6);
  });

  it('a laid-back voice reads as late, not as swung', () => {
    const r = voiceTiming(onsets([0, 0.25, 0.5, 0.75], 16, 10), 1);
    expect(r.swingPct).toBeCloseTo(50, 6);
    expect(r.offsetMs).toBeCloseTo(10, 6);
    expect(r.offsetPct16).toBeCloseTo((10 / (BEAT / 4)) * 100, 6);
  });

  it('pairs within 2 % of even count as straight', () => {
    expect(voiceTiming(onsets([0, 0.255, 0.5, 0.755]), 1).swingPct).toBe(50);
  });

  it('nothing to measure: no onsets, or too few for swing', () => {
    expect(voiceTiming([], 1)).toEqual({ swingPct: null, swingGrid: null, offsetMs: null, offsetPct16: null, spreadMs: null, spread: null });
    expect(voiceTiming(onsets([0], 3), 1).swingPct).toBeNull();
  });
});
