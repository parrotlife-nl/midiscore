import { describe, expect, test } from 'vitest';
import { msToTick, tickToMs, type TempoMap } from '../src/index';

describe('tempo maps', () => {
  const map: TempoMap = [
    { at: 0, bpm: 120 },
    { at: 1920, bpm: 60 },
  ];

  test('ticks to milliseconds across a tempo change', () => {
    expect(tickToMs(0, map)).toBe(0);
    expect(tickToMs(480, map)).toBe(500);
    expect(tickToMs(1920, map)).toBe(2000);
    expect(tickToMs(2400, map)).toBe(3000);
  });

  test('milliseconds to ticks is the inverse', () => {
    for (const tick of [0, 100, 1920, 2000, 5000]) expect(msToTick(tickToMs(tick, map), map)).toBeCloseTo(tick, 9);
  });
});
