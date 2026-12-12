import { describe, expect, it } from 'vitest';
import { detectMode, type ModeEvidence } from '@miditools/core';

// Twelve pitch-class bins from a list of (pc, weight).
const bins = (...xs: [number, number][]) => {
  const a = new Array(12).fill(0);
  for (const [pc, w] of xs) a[pc] += w;
  return a;
};
const WHITE = [0, 2, 4, 5, 7, 9, 11];

/** White-key music with `home` in the bass, the chord roots and each phrase start. */
const white = (home: number): ModeEvidence => ({
  pcs: bins(...WHITE.map((pc) => [pc, 1] as [number, number]), [home, 2], [(home + 7) % 12, 0.5]),
  bass: bins([home, 6], [(home + 7) % 12, 1]),
  roots: bins([home, 4], [(home + 5) % 12, 1], [(home + 7) % 12, 1]),
  phrase: bins([home, 4]),
});

describe('detectMode', () => {
  it.each([
    [0, 'major'],
    [9, 'minor'],
    [2, 'dorian'],
    [4, 'phrygian'],
    [5, 'lydian'],
    [7, 'mixolydian'],
  ] as const)('white keys around pitch class %i read as %s', (home, mode) => {
    const [best, second] = detectMode(white(home))!;
    expect(best.tonicPc).toBe(home);
    expect(best.mode).toBe(mode);
    expect(best.score).toBeGreaterThan(second.score);
  });

  it('a raised seventh in A minor reads as harmonic minor', () => {
    const ev = white(9);
    ev.pcs = bins([9, 3], [11, 1], [0, 1.5], [2, 1], [4, 2], [5, 1], [8, 1.5]);
    expect(detectMode(ev)![0]).toMatchObject({ tonicPc: 9, mode: 'harmonic_minor', majorMinor: 'minor' });
  });

  it('marks modes with a major third as major for the key signature', () => {
    expect(detectMode(white(7))![0].majorMinor).toBe('major');
    expect(detectMode(white(2))![0].majorMinor).toBe('minor');
  });

  it('gives a confidence between 0 and 1, lower for the runner-up', () => {
    const [best, second] = detectMode(white(2))!;
    expect(best.confidence).toBeGreaterThan(0);
    expect(best.confidence).toBeLessThanOrEqual(1);
    expect(second.confidence).toBeLessThanOrEqual(best.confidence);
  });

  it('returns null with silence or a single pitch class', () => {
    const none = bins();
    expect(detectMode({ pcs: none, bass: none, roots: none, phrase: none })).toBeNull();
    expect(detectMode({ pcs: bins([0, 5]), bass: none, roots: none, phrase: none })).toBeNull();
  });

  it('works on the pitch classes alone', () => {
    const none = bins();
    const r = detectMode({ pcs: bins([0, 4], [2, 1], [4, 3], [5, 1], [7, 3], [9, 1], [11, 1]), bass: none, roots: none, phrase: none });
    expect(r![0]).toMatchObject({ tonicPc: 0, mode: 'major' });
  });
});
