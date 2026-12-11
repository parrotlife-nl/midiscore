import { describe, expect, test } from 'vitest';
import { OFFSET_LIMIT_MS, StampMapper } from '../src/midi/stamps';

/** Feeds messages sent every 25 ms, back after 1.5 ms, stamped `early` ms early, handled `delays[i]` ms after arrival. */
function run(m: StampMapper, early: number, delays: number[]) {
  return delays.map((d, i) => {
    const arrived = 1000 + 25 * i + 1.5;
    return { arrived, got: m.map(arrived - early, arrived + d) };
  });
}

describe('StampMapper', () => {
  test('a correct browser is left alone', () => {
    const m = new StampMapper();
    const out = run(m, 0, [0.3, 5, 0.4, 0.2, 1, 0.3, 0.5, 0.2, 0.4, 0.3]);
    for (const { arrived, got } of out) expect(got).toBe(arrived);
    expect(m.offset).toBe(0);
  });

  test('Chromium on Windows: stamps 20 ms early are corrected from the first message', () => {
    const m = new StampMapper();
    const delays = [0.6, 2.2, 0.9, 3.0, 0.7, 1.4, 0.8, 1.1];
    const out = run(m, 20, delays);
    expect(m.offset).toBeCloseTo(20.6, 9);
    // Message 1 already lands on the performance.now() timeline, within its own handler delay of the true arrival;
    // every later one within the smallest delay seen (0.6 ms).
    for (const { arrived, got } of out) expect(got - arrived).toBeCloseTo(0.6, 9);
  });

  test('Firefox on Windows: stamps 125 ms early, whole milliseconds', () => {
    const m = new StampMapper();
    const out = [0, 1, 2, 3].map((i) => {
      const arrived = 2000 + 30 * i;
      return { arrived, got: m.map(Math.round(arrived - 125), arrived + 0.4 + (i % 2)) };
    });
    for (const { arrived, got } of out) expect(Math.abs(got - arrived)).toBeLessThan(1.5);
  });

  test('a slow first message on a correct browser gives a temporary offset that heals', () => {
    const m = new StampMapper();
    const out = run(m, 0, [40, 0.3, 0.5, 0.2, 0.4, 0.3]);
    for (let i = 1; i < out.length; i++) expect(out[i].got).toBeGreaterThanOrEqual(out[i - 1].got);
    expect(m.offset).toBe(0);
    for (const { arrived, got } of out.slice(3)) expect(got).toBe(arrived);
  });

  test('mapped times never step back while the minimum settles', () => {
    const m = new StampMapper();
    // Stamps 20 ms early; the smallest delay only shows up late, so the offset shrinks after it is first applied.
    const out = run(m, 20, [5, 5, 5, 5, 5, 5, 5, 5, 5, 0.2, 5, 5]);
    for (let i = 1; i < out.length; i++) expect(out[i].got).toBeGreaterThanOrEqual(out[i - 1].got);
    // Equal-time messages: the second may not come out before the first.
    const a = m.map(1500, 1525), b = m.map(1500, 1520.3);
    expect(b).toBeGreaterThanOrEqual(a);
  });

  test('stamps in the future are pulled back to the handler time at once', () => {
    const m = new StampMapper();
    expect(m.map(2005, 2000)).toBe(2000);
    expect(m.offset).toBe(-5);
  });

  test('a missing stamp means now; reset forgets the offset', () => {
    const m = new StampMapper();
    expect(m.map(0, 500)).toBe(500);
    run(m, 30, [0]);
    expect(m.offset).toBe(30);
    m.reset();
    expect(m.offset).toBe(0);
    expect(m.map(100, 101)).toBe(100);
    expect(OFFSET_LIMIT_MS).toBe(2);
  });
});
