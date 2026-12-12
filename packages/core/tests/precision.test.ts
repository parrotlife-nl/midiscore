import { describe, expect, it } from 'vitest';
import { isQuantized, measureTimestampResolution, smallestReliableStep, type Clock } from '@miditools/core';

/** A clock that advances `tick` ms per read and reports in steps of `resolution` ms. */
function quantizedClock(tick: number, resolution: number, start = 1000): Clock {
  let t = start;
  return () => {
    t += tick;
    return Math.floor(t / resolution) * resolution;
  };
}

/** A clock that replays a list of readings, then holds the last one. */
function replay(readings: number[]): Clock {
  let i = 0;
  return () => readings[Math.min(i++, readings.length - 1)]!;
}

describe('smallestReliableStep', () => {
  it('ignores rare steps far below the real resolution', () => {
    const steps = [...Array.from({ length: 199 }, () => 0.1), 0.001];
    expect(smallestReliableStep(steps)).toBeCloseTo(0.1, 9);
  });

  it('takes the 10th-percentile observed step', () => {
    // sorted 1..10: index floor(9 × 0.1) = 0 → 1; 1..20: index 1 → 2
    expect(smallestReliableStep([10, 9, 8, 7, 6, 5, 4, 3, 2, 1])).toBe(1);
    expect(smallestReliableStep(Array.from({ length: 20 }, (_, i) => i + 1))).toBe(2);
  });

  it('throws without positive steps', () => {
    expect(() => smallestReliableStep([])).toThrow(RangeError);
    expect(() => smallestReliableStep([0, 0])).toThrow(RangeError);
  });
});

describe('isQuantized', () => {
  it('recognises a 1 ms grid', () => {
    expect(isQuantized([100, 101, 105], 1)).toBe(true);
    expect(isQuantized([100, 100.4, 105], 1)).toBe(false);
    expect(isQuantized([12345.6, 12345.7], 0.1)).toBe(true);
    expect(isQuantized([1, 2], 0)).toBe(false);
  });
});

describe('measureTimestampResolution', () => {
  it('finds a 1 ms floor on a 1 ms clock', () => {
    const r = measureTimestampResolution({ clock: quantizedClock(0.3, 1), crossOriginIsolated: false });
    expect(r.floorMs).toBe(1);
    expect(r.clockStepMs).toBe(1);
    expect(r.method).toBe('performance-now');
    expect(r.steps).toBe(200);
    expect(r.samples).toBeGreaterThan(r.steps);
    expect(r.crossOriginIsolated).toBe(false);
    expect(r.inputQuantumMs).toBeUndefined();
  });

  it('finds a 5 µs floor on a cross-origin isolated clock', () => {
    const r = measureTimestampResolution({
      clock: quantizedClock(0.002, 0.005),
      crossOriginIsolated: true,
      browser: 'Test 1.0',
    });
    expect(r.floorMs).toBeCloseTo(0.005, 9);
    expect(r.crossOriginIsolated).toBe(true);
    expect(r.browser).toBe('Test 1.0');
  });

  it('stops at the time budget', () => {
    let t = 0;
    const r = measureTimestampResolution({ clock: () => (t += 10), budgetMs: 50 });
    expect(r.steps).toBe(5);
    expect(r.floorMs).toBe(10);
  });

  it('throws when the clock never advances', () => {
    expect(() => measureTimestampResolution({ clock: () => 42, maxReads: 1000 })).toThrow(RangeError);
  });

  it('raises the floor to the grid of quantized MIDI input timestamps', () => {
    const events = [100, 101, 101, 103, 104, 106, 107, 108, 110, 111, 112];
    const r = measureTimestampResolution({ clock: quantizedClock(0.002, 0.005), eventTimestamps: events });
    expect(r.method).toBe('performance-now+midi-input');
    expect(r.inputQuantumMs).toBe(1);
    expect(r.eventSamples).toBe(events.length);
    expect(r.floorMs).toBe(1);
  });

  it('keeps the clock floor when input timestamps are not on a grid', () => {
    const events = [100.013, 100.351, 100.702, 101.04, 101.377, 101.716, 102.059];
    const r = measureTimestampResolution({ clock: quantizedClock(0.002, 0.005), eventTimestamps: events });
    expect(r.inputQuantumMs).toBeUndefined();
    expect(r.floorMs).toBeCloseTo(0.005, 9);
  });

  it('ignores fuzz steps when replaying a recorded clock', () => {
    const readings: number[] = [0];
    for (let i = 1; i <= 300; i++) readings.push(readings[i - 1]! + (i % 100 === 0 ? 0.001 : 0.1));
    const r = measureTimestampResolution({ clock: replay(readings), targetSteps: 300 });
    expect(r.floorMs).toBeCloseTo(0.1, 9);
  });

  it('runs on the real performance.now()', () => {
    const r = measureTimestampResolution();
    expect(r.floorMs).toBeGreaterThan(0);
    expect(r.floorMs).toBeLessThan(20);
  });
});

describe('MIDI input grid (messages further apart than the grid)', () => {
  const fineClock = () => quantizedClock(0.002, 0.005);
  it('finds a 1 ms grid from stamps 3 ms apart', () => {
    const r = measureTimestampResolution({ clock: fineClock(), eventTimestamps: [100, 103, 106, 109, 112] });
    expect(r.inputQuantumMs).toBe(1);
    expect(r.floorMs).toBe(1);
  });
  it('finds a 0.1 ms grid', () => {
    const r = measureTimestampResolution({ clock: fineClock(), eventTimestamps: [100.1, 107.3, 131.6, 140.0, 165.2, 170.9] });
    expect(r.inputQuantumMs).toBe(0.1);
  });
  it('does not guess a coarse grid from a handful of stamps', () => {
    const r = measureTimestampResolution({ clock: fineClock(), eventTimestamps: [100, 103] });
    expect(r.floorMs).toBeLessThan(1);
  });
});

describe('whole-ms MIDI stamps about 6 ms apart (reviewer case)', () => {
  it('give a 1 ms floor', () => {
    const r = measureTimestampResolution({ clock: quantizedClock(0.002, 0.005), eventTimestamps: [1000, 1006, 1012, 1019, 1025, 1031, 1037] });
    expect(r.inputQuantumMs).toBe(1);
    expect(r.floorMs).toBe(1);
  });
});


describe('MIDI input grid with an offset (Windows real gear, #58)', () => {
  const fineClock = () => quantizedClock(0.002, 0.005);
  // A seeded spread of gaps around 3 ms, as Timing's self-test burst sends them.
  const burst = (n: number, at: (k: number) => number) => {
    let x = 0x5e1f;
    const out: number[] = [];
    let ms = 1000;
    for (let i = 0; i < n; i++) {
      x = (x * 1103515245 + 12345) % 2 ** 31;
      ms += 3 + (x % 3);
      out.push(at(ms));
    }
    return out;
  };

  it('finds whole milliseconds plus 0.2 as a 1 ms grid at offset 0.2, not 0.1 ms', () => {
    const r = measureTimestampResolution({ clock: fineClock(), eventTimestamps: burst(64, (ms) => ms + 0.2) });
    expect(r.inputQuantumMs).toBe(1);
    expect(r.inputGridOffsetMs).toBeCloseTo(0.2, 6);
    expect(r.floorMs).toBe(1);
  });

  it('a short run of five stamps on an offset grid is found too', () => {
    const r = measureTimestampResolution({ clock: fineClock(), eventTimestamps: [1000.2, 1003.2, 1007.2, 1010.2, 1013.2] });
    expect(r.inputQuantumMs).toBe(1);
  });

  it('a 1 ms grid with a little jitter and a few strays is still 1 ms, not 0.005', () => {
    let x = 7;
    const jitter = () => ((x = (x * 48271) % 2147483647) / 2147483647 - 0.5) * 0.06; // ±0.03 ms
    const stamps = burst(64, (ms) => ms + 0.8 + jitter());
    stamps[10] = stamps[10]! + 0.45;
    stamps[30] = stamps[30]! + 0.37;
    const r = measureTimestampResolution({ clock: fineClock(), eventTimestamps: stamps });
    expect(r.inputQuantumMs).toBe(1);
    expect(r.inputGridOffsetMs).toBeCloseTo(0.8, 1);
  });

  it('a 0.5 ms grid at offset 0.25 is 0.5, not 1', () => {
    const r = measureTimestampResolution({ clock: fineClock(), eventTimestamps: burst(32, (ms) => ms + 0.25 + (ms % 2) * 0.5) });
    expect(r.inputQuantumMs).toBe(0.5);
    expect(r.inputGridOffsetMs).toBeCloseTo(0.25, 6);
  });

  it('stamps spread evenly over the millisecond have no grid', () => {
    let x = 3;
    const r = measureTimestampResolution({
      clock: fineClock(),
      eventTimestamps: burst(64, (ms) => ms + (x = (x * 48271) % 2147483647) / 2147483647),
    });
    expect(r.inputQuantumMs).toBeUndefined();
    expect(r.floorMs).toBeCloseTo(0.005, 9);
  });
});
