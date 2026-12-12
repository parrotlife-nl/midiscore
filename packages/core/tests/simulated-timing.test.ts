/** The simulated cases Timing needs (Timing §6, §17): extra pulses, DIN serialisation, follower response, free runners, coarse stamps. */
import { describe, expect, test } from 'vitest';
import {
  createClockSource,
  createFollower,
  createFreeRunner,
  createLoopback,
  DIN_BYTE_MS,
  intervalJitter,
  measureTimestampResolution,
  Scheduler,
  VirtualClock,
  type MidiInputPort,
  type MidiMessage,
} from '../src/index';

function collect(port: MidiInputPort) {
  const got: MidiMessage[] = [];
  port.addListener((m) => got.push(m));
  return got;
}

const PULSE = 500 / 24; // at 120 BPM

describe('clock source: extra pulses', () => {
  test('an extra pulse halfway after the given pulse numbers, counted apart from drops', () => {
    const clock = new VirtualClock();
    const src = createClockSource({ clock, bpm: 120, extra: { pulses: [10, 50] }, drop: { pulses: [30] } });
    const got = collect(src);
    src.start(0);
    clock.advanceTo(99.5 * PULSE);
    const times = got.filter((m) => m.data[0] === 0xf8).map((m) => m.timeStamp);
    expect(src.extras).toEqual([10, 50]);
    expect(src.dropped).toEqual([30]);
    expect(times).toHaveLength(100 - 1 + 2);
    for (const x of [10.5, 50.5]) expect(times.some((t) => Math.abs(t - x * PULSE) < 1e-9)).toBe(true);
    const iv = intervalJitter(times);
    expect(times.slice(1).filter((t, i) => t - times[i] < 0.75 * iv.medianInterval)).toHaveLength(4);
    expect(times.slice(1).filter((t, i) => t - times[i] > 1.5 * iv.medianInterval)).toHaveLength(1);
  });

  test('switching extras on shifts neither the jitter nor the drops', () => {
    const run = (extra?: { probability: number }) => {
      const clock = new VirtualClock();
      const src = createClockSource({ clock, bpm: 120, seed: 4, jitter: { kind: 'normal', mean: 0, sd: 0.5 }, drop: { probability: 0.02 }, extra });
      const got = collect(src);
      src.start(0);
      clock.advanceTo(3000 * PULSE);
      return { times: got.filter((m) => m.data[0] === 0xf8).map((m) => m.timeStamp), dropped: [...src.dropped], extras: [...src.extras] };
    };
    const plain = run();
    const withExtras = run({ probability: 0.01 });
    expect(withExtras.extras.length).toBeGreaterThan(15);
    expect(withExtras.extras.length).toBeLessThan(45);
    expect(withExtras.dropped).toEqual(plain.dropped);
    expect(withExtras.times).toHaveLength(plain.times.length + withExtras.extras.length);
    const all = new Set(withExtras.times);
    // The last pulse may fall past the end of the shorter run's window.
    for (const t of plain.times.slice(0, -1)) expect(all.has(t)).toBe(true);
  });
});

describe('loopback: DIN serialisation', () => {
  test('a burst queues on the wire at 0.32 ms per byte; later messages wait for the earlier ones', () => {
    const clock = new VirtualClock();
    const lb = createLoopback({ clock, byteMs: DIN_BYTE_MS, delay: 1 });
    const got = collect(lb.input);
    for (let i = 0; i < 10; i++) lb.output.send([0xb0, 1, i], 100);
    lb.output.send([0x90, 60, 100], 100);
    lb.output.send([0xf8], 200);
    clock.advanceTo(300);
    expect(got).toHaveLength(12);
    got.slice(0, 11).forEach((m, i) => expect(m.timeStamp).toBeCloseTo(100 + (i + 1) * 3 * 0.32 + 1, 9));
    expect(got[11].timeStamp).toBeCloseTo(200 + 0.32 + 1, 9);
  });

  test('a dense CC stream delays the pings that share the output', () => {
    const run = (ccPerSecond: number) => {
      const clock = new VirtualClock();
      const lb = createLoopback({ clock, byteMs: DIN_BYTE_MS });
      const got = collect(lb.input);
      for (let t = 0; t < 1000; t += 1000 / ccPerSecond) lb.output.send([0xb0, 7, 64], t);
      for (let t = 10.3; t < 1000; t += 50) lb.output.send([0x90, 60, 100], t);
      clock.advanceTo(2000);
      const pings = got.filter((m) => m.data[0] === 0x90).map((m, i) => m.timeStamp - (10.3 + i * 50));
      return Math.max(...pings);
    };
    expect(run(1)).toBeCloseTo(0.96, 9); // alone on the wire: just its own 3 bytes
    expect(run(1000)).toBeGreaterThan(0.96); // waits behind a CC still being sent
    expect(run(1000)).toBeLessThanOrEqual(1.92 + 1e-9);
  });

  test('queueLimitBytes: messages sent while the queue is over the limit are lost, counted apart from random loss', () => {
    const clock = new VirtualClock();
    const lb = createLoopback({ clock, byteMs: DIN_BYTE_MS, queueLimitBytes: 12 });
    const got = collect(lb.input);
    for (let i = 0; i < 10; i++) lb.output.send([0xb0, 1, i], 100);
    clock.advanceTo(200);
    // Message i finds 3·i bytes queued: 0..4 fit (≤ 12), 5..9 find 15 and are lost.
    expect(got.map((m) => m.data[2])).toEqual([0, 1, 2, 3, 4]);
    expect(lb.overflowed).toBe(5);
    expect(lb.lost).toBe(0);
    expect(lb.sent).toBe(10);
  });
});

describe('follower: start response and tempo lag', () => {
  function run(options: Parameters<typeof createFollower>[0], tempoChange?: { bpm: number; at: number }) {
    const clock = new VirtualClock();
    const scheduler = new Scheduler({ clock, ticks: clock.ticks() });
    const f = createFollower({ clock, ...options });
    const got = collect(f.input);
    const pulses: number[] = [];
    scheduler.onSent((e) => e.data?.[0] === 0xf8 && pulses.push(e.t));
    const clk = scheduler.midiClock(f.output, { bpm: 120 });
    clk.start(1000);
    if (tempoChange) clk.setTempo(tempoChange.bpm, tempoChange.at);
    clk.stop(1000 + 20 * 500);
    clock.advanceTo(1000 + 21 * 500);
    return { ons: got.filter((m) => m.data[0] === 0x99).map((m) => m.timeStamp), pulses };
  }

  test('startResponseMs: the first note no earlier than that after Start; notes due before it are not played', () => {
    const { ons } = run({ startResponseMs: 300 });
    expect(ons[0]).toBe(1300);
    expect(ons[1]).toBe(1375); // 1125 and 1250 fell inside the start response
    expect(run({}).ons[0]).toBe(1000);
  });

  test('tempoLagBeats: the old tempo places the notes inside a beat for that many beats after a change', () => {
    const change = { bpm: 150, at: 1000 + 10 * 500 }; // beat 10 is the first at the new tempo
    const offsets = (lag: number) => {
      const { ons, pulses } = run({ tempoLagBeats: lag }, change);
      return ons.map((t, i) => t - pulses[i * 6]);
    };
    expect(offsets(0).every((o) => Math.abs(o) < 1e-9)).toBe(true);
    const lagged = offsets(2);
    const off = (beat: number) => lagged.slice(beat * 4, beat * 4 + 4).map((o) => Math.round(o * 1000) / 1000);
    expect(off(9)).toEqual([0, 0, 0, 0]);
    // Old pulse 500/24 ms against new 400/24: notes on pulses 6, 12, 18 come 25, 50, 75 ms late.
    expect(off(10)).toEqual([0, 25, 50, 75]);
    expect(off(11)).toEqual([0, 25, 50, 75]);
    expect(off(12)).toEqual([0, 0, 0, 0]);
  });
});

describe('free-running device', () => {
  test('two at +0 and +25 ppm at 120 BPM drift apart by 1.5 ms per minute', () => {
    const clock = new VirtualClock();
    const a = createFreeRunner({ clock, bpm: 120, note: 36 });
    const b = createFreeRunner({ clock, bpm: 120, tempoErrorPpm: 25, channel: 1, note: 38 });
    const gotA = collect(a);
    const gotB = collect(b);
    a.start(100);
    b.start(100);
    clock.advanceTo(100 + 10 * 60000 + 100);
    const onA = gotA.filter((m) => m.data[0] === 0x99).map((m) => m.timeStamp);
    const onB = gotB.filter((m) => m.data[0] === 0x91 && m.data[1] === 38).map((m) => m.timeStamp);
    expect(onA.length).toBeGreaterThanOrEqual(1200);
    const n = Math.min(onA.length, onB.length);
    const perMinute = (onB[n - 1] - onA[n - 1]) / ((onA[n - 1] - onA[0]) / 60000);
    expect(perMinute).toBeCloseTo(1.5, 3);
    expect(onB[120] - onA[120]).toBeCloseTo(1.5, 6); // after one minute
    expect(gotA.filter((m) => m.data[0] === 0x89)).toHaveLength(onA.length);
  });

  test('startAt: starts by itself once someone listens; jitter is seeded', () => {
    const clock = new VirtualClock();
    const run = () => {
      const r = createFreeRunner({ clock, bpm: 100, startAt: 0, jitter: { kind: 'normal', mean: 0, sd: 1 }, seed: 3 });
      return r;
    };
    const r1 = run();
    const got1 = collect(r1);
    const r2 = run();
    const got2 = collect(r2);
    clock.advanceTo(6000);
    const ons = got1.filter((m) => m.data[0] === 0x99).map((m) => m.timeStamp);
    expect(ons).toHaveLength(10);
    expect(got2.map((m) => m.timeStamp)).toEqual(got1.map((m) => m.timeStamp));
    ons.forEach((t, i) => expect(Math.abs(t - i * 600)).toBeLessThan(5));
  });
});

describe('coarse input timestamps', () => {
  test('timestampGridMs floors delivered stamps; the precision self-test reports the 1 ms grid', () => {
    const clock = new VirtualClock();
    const src = createClockSource({ clock, bpm: 120, jitter: { kind: 'normal', mean: 0, sd: 0.3 }, timestampGridMs: 1, seed: 2 });
    const got = collect(src);
    src.start(0.25);
    clock.advanceTo(100 * PULSE);
    const stamps = got.filter((m) => m.data[0] === 0xf8).map((m) => m.timeStamp);
    expect(stamps.every((t) => Number.isInteger(t))).toBe(true);
    expect(src.idealTimes.slice(0, 5).some((t) => !Number.isInteger(t))).toBe(true);
    let t = 0;
    const result = measureTimestampResolution({ clock: () => (t += 0.005), eventTimestamps: stamps, crossOriginIsolated: true });
    expect(result.inputQuantumMs).toBe(1);
    expect(result.floorMs).toBe(1);
  });
});

describe('clock source: autoStartMs', () => {
  test('starts that long after the first listener arrives and goes quiet when the last one leaves', () => {
    const clock = new VirtualClock();
    clock.advanceTo(100);
    const src = createClockSource({ clock, bpm: 120, autoStartMs: 50 });
    const got: MidiMessage[] = [];
    const off = src.addListener((m) => got.push(m));
    clock.advanceTo(150 + 10 * PULSE);
    expect(got[0]!.data[0]).toBe(0xfa);
    expect(got[0]!.timeStamp).toBe(150);
    expect(got.filter((m) => m.data[0] === 0xf8)).toHaveLength(11);
    off();
    const n = got.length;
    clock.advanceTo(2000);
    expect(got).toHaveLength(n);
  });

  test('without it, a listener alone starts nothing', () => {
    const clock = new VirtualClock();
    const got = collect(createClockSource({ clock, bpm: 120 }));
    clock.advanceTo(1000);
    expect(got).toEqual([]);
  });

  test('refuses a negative delay', () => {
    expect(() => createClockSource({ clock: new VirtualClock(), bpm: 120, autoStartMs: -1 })).toThrow(RangeError);
  });
});

describe('follower: setPulsesPerNote', () => {
  function runs(change: (f: ReturnType<typeof createFollower>) => void) {
    const clock = new VirtualClock();
    const scheduler = new Scheduler({ clock, ticks: clock.ticks() });
    const f = createFollower({ clock });
    const got = collect(f.input);
    const ons = () => got.filter((m) => m.data[0] === 0x99).map((m) => m.timeStamp);
    const clk = scheduler.midiClock(f.output, { bpm: 120 });
    clk.start(1000);
    clk.stop(1000 + 2 * 500);
    clock.advanceTo(2500);
    const first = ons();
    change(f);
    const clk2 = scheduler.midiClock(f.output, { bpm: 120 });
    clk2.start(3000);
    clk2.stop(3000 + 2 * 500);
    clock.advanceTo(4500);
    return { first, second: ons().slice(first.length) };
  }

  test('sixteenths in one run, beats in the next, on the same ports', () => {
    const { first, second } = runs((f) => f.setPulsesPerNote(24));
    expect(first).toEqual([1000, 1125, 1250, 1375, 1500, 1625, 1750, 1875]);
    expect(second).toEqual([3000, 3500]);
  });

  test('refuses a grid that is not a whole number of pulses', () => {
    const f = createFollower({ clock: new VirtualClock() });
    expect(() => f.setPulsesPerNote(0)).toThrow(RangeError);
    expect(() => f.setPulsesPerNote(2.5)).toThrow(RangeError);
    expect(() => createFollower({ clock: new VirtualClock(), pulsesPerNote: 0 })).toThrow(RangeError);
  });
});
