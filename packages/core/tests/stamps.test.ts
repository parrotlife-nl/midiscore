import { describe, expect, test } from 'vitest';
import { OFFSET_LIMIT_MS, StampMapper } from '../src/midi/stamps';

describe('StampMapper', () => {
  test('a correct browser is left alone', () => {
    const m = new StampMapper();
    // Handlers run 0.3–5 ms after the stamp (a busy page now and then).
    expect(m.map(1000, 1000.3)).toBe(1000);
    expect(m.map(1020, 1025)).toBe(1020);
    expect(m.offset).toBe(0);
  });

  test('Chromium on Windows: stamps 20 ms early are moved onto performance.now()', () => {
    const m = new StampMapper();
    // Sent at t, back on the wire 1.5 ms later, stamped 20 ms early, handled 0.6–3 ms after arrival.
    const sent = [1000, 1037, 1081, 1104, 1150, 1199];
    const handled = [0.6, 2.2, 0.9, 3.0, 0.7, 1.4];
    const trips = sent.map((t, i) => m.map(t + 1.5 - 20, t + 1.5 + handled[i]) - t);
    // The offset is the smallest delay seen so far, so round trips are positive again: the true 1.5 ms plus the
    // smallest handler delay (0.6 ms).
    for (const rt of trips) expect(rt).toBeGreaterThan(0);
    expect(m.offset).toBeCloseTo(20.6, 9);
    expect(trips[trips.length - 1]).toBeCloseTo(2.1, 9);
  });

  test('stamps in the future are pulled back to the handler time', () => {
    const m = new StampMapper();
    expect(m.map(2005, 2000)).toBe(2000);
    expect(m.offset).toBe(-5);
  });

  test('a missing stamp means now; reset forgets the offset', () => {
    const m = new StampMapper();
    expect(m.map(0, 500)).toBe(500);
    m.map(100, 130);
    expect(m.offset).toBe(30);
    m.reset();
    expect(m.offset).toBe(0);
    expect(OFFSET_LIMIT_MS).toBe(2);
  });
});
